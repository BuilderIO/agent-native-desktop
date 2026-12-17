import { selectedWorkspaceAppKey } from "@agent-native/shell";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { addAgentChatTab, captureAgentChatOrigin } from "~/chatSidebarTabs";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { showThreadTab, threadSelection } from "~/launcherThreadTabs";
import { isEditableFocused } from "~/lib/editableFocus";
import { attachModJobChat } from "./modJobChat";
import { modJobGateway } from "./modJobGateway";
import { openModChat } from "./modAppChat";
import { requestConnectAi } from "~/lib/connectAi";
import {
  acquireForMod,
  activeEditor,
  consumePrerequisiteError,
  editors,
  noteModChanges,
  pendingAppSetup,
  syncInstalledSourceApp,
} from "./library";
import { MOD_JOB_FAILURE_TEXT, classifyFailure, errorDetail, modJobStore } from "./modJobs";
import { applyReviewedGet, connected } from "./reviewedGet";
import type { useAdaptationHost } from "./useAdaptationHost";
import type { ReviewedMod, ReviewedStatus } from "./useReviewedMods";

type Entry = {
  item: ReviewedMod;
  jobId: string;
  controller: AbortController;
  phase: "waiting" | "preparing" | "building" | "failed" | "cancelled";
  chat?: ScopedThreadRef;
  // True once an agent turn has been sent in `chat`; only then is it worth watching.
  asked?: boolean;
  connectAI?: boolean;
  failure?: string;
  hostFailure?: ReviewedMod["failure"];
  native?: PromiseWithResolvers<ReviewedMod>;
  submittedToHost?: boolean;
  attemptId?: string;
  submitted?: PromiseWithResolvers<void>;
  done: Promise<void>;
};

const entries = new Map<string, Entry>();
// A cancelled turn can still be finishing in its private copy. Serialize
// subsequent work until the writer has settled, even if the user retries.
const active = new Set<Entry>();
const listeners = new Set<() => void>();
// Render from a snapshot, not the mutable queue. A failure or cancellation
// can arrive between catalog replies while the catalog rows retain identity.
let snapshot: ReadonlyMap<string, Readonly<Entry>> = new Map();
function notify() {
  snapshot = new Map(Array.from(entries, ([id, entry]) => [id, { ...entry }]));
  for (const listener of listeners) listener();
}

export function subscribeToGets(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const getQueueSnapshot = () => snapshot;
export function hasPendingGets(appId: string) {
  return [...active].some((entry) => entry.item.appId === appId);
}

function pending(entry: Entry) {
  return entry.phase !== "failed" && entry.phase !== "cancelled";
}

// An Update runs in the host one at a time. Clicks that arrive while another
// is running wait here, in order, and start on their own.
const waitingUpdates = new Set<string>();
let updateTail: Promise<void> = Promise.resolve();
let updatesInFlight = 0;

export function enqueueUpdate(id: string, idle: () => Promise<void>, run: () => Promise<void>) {
  if (waitingUpdates.has(id)) return updateTail;
  const queued = updatesInFlight > 0;
  updatesInFlight++;
  if (queued) {
    waitingUpdates.add(id);
    notify();
  }
  const mine = updateTail.then(async () => {
    await idle();
    if (queued && !waitingUpdates.delete(id)) return;
    notify();
    await run();
    await idle();
  });
  updateTail = mine.catch(() => {}).finally(() => void updatesInFlight--);
  return mine;
}

export function cancelUpdate(id: string) {
  const waiting = waitingUpdates.delete(id);
  if (waiting) notify();
  return waiting;
}

export function getRow(item: ReviewedMod, queue: typeof snapshot): ReviewedMod {
  const entry = queue.get(item.id);
  if (waitingUpdates.has(item.id) && !entry)
    return { ...item, phase: "waiting", operation: "update", canAdapt: false };
  if (item.installed) return item;
  if (!entry) {
    if (!item.canAdapt) return item;
    const { error: _error, disabledReason: _disabled, ...available } = item;
    return available;
  }
  const { error: _error, failure: _failure, disabledReason: _disabled, attempt, ...base } = item;
  return {
    ...base,
    ...(entry.submittedToHost && attempt && { attempt }),
    phase:
      entry.native && (item.phase === "waiting" || item.phase === "building")
        ? item.phase
        : entry.phase,
    ...(entry.phase === "building" && !entry.native && { applying: true }),
    operation: "install",
    canAdapt: false,
    ...(entry.chat && (entry.asked || entry.phase === "failed") && { adaptationChat: entry.chat }),
    ...(entry.connectAI
      ? { connectAI: true, error: m(msg("Connect AI")) }
      : entry.phase === "failed" && {
          ...(entry.hostFailure && { failure: entry.hostFailure }),
          error: entry.failure ?? m(MOD_JOB_FAILURE_TEXT.unknown),
        }),
  };
}

// True when the user cancelled this Get while its request was still on its way to the host.
export function markGetSubmitted(id: string, attemptId?: string) {
  const entry = entries.get(id);
  if (entry) {
    entry.submittedToHost = true;
    if (attemptId) entry.attemptId = attemptId;
    notify();
  }
  return !!entry?.native && entry.controller.signal.aborted;
}

export function rejectGetSubmission(id: string, error?: string) {
  const entry = entries.get(id);
  if (!entry?.native) return;
  const reason = error?.trim();
  if (reason && !entry.failure) entry.failure = reason;
  entry.native.reject(new Error(reason || "The install did not finish."));
}

// The installer reports conflicts asynchronously. Continue only an explicit
// click from this renderer, never a historical failure or a card mounting.
export function observeGets(status: ReviewedStatus) {
  for (const entry of entries.values()) {
    if (status.snapshot && !entry.submittedToHost) continue;
    const row = status.items.find((item) => item.id === entry.item.id);
    // A retry in another window owns its own outcome and any recovery chat.
    if (entry.attemptId && row?.attempt && entry.attemptId !== row.attempt.id) {
      if (entry.native) {
        entry.controller.abort();
        entry.native.reject(new Error("The install was superseded."));
        fail(entry);
      }
      if (!pending(entry)) {
        entries.delete(entry.item.id);
        notify();
      }
      continue;
    }
    if (!entry.native) continue;
    if (
      row &&
      (row.canAdapt ||
        row.installed ||
        row.phase === "failed" ||
        (row.phase === "cancelled" && !status.busy))
    ) {
      entry.native.resolve(row);
    } else if (!status.busy && entry.submittedToHost) {
      entry.native.reject(new Error("The install did not finish."));
    }
  }
  return {
    ...status,
    items: status.items.map((item) => getRow(item, entries)),
    busy: status.busy || [...entries.values()].some(pending),
  };
}

function fail(entry: Entry) {
  if (entries.get(entry.item.id) !== entry || !pending(entry)) return;
  const phase = entry.controller.signal.aborted ? "cancelled" : "failed";
  entry.phase = phase;
  delete entry.native;
  const failure =
    phase === "failed" ? (entry.hostFailure?.kind ?? classifyFailure(entry.failure)) : undefined;
  const detail =
    phase === "failed"
      ? errorDetail(entry.connectAI ? "Connect AI to continue." : entry.failure)
      : undefined;
  modJobStore.patch(entry.jobId, (j) => ({
    ...j,
    status: phase,
    ...(failure ? { failure } : {}),
    ...(detail ? { detail } : {}),
    items: j.items.map((row) => ({
      ...row,
      phase,
      ...(failure ? { failure } : {}),
      ...(detail ? { detail } : {}),
    })),
  }));
  notify();
}

export function cancelGet(id: string) {
  const entry = entries.get(id);
  if (!entry || !pending(entry)) return false;
  if (entry.native) {
    entry.controller.abort();
    return false;
  }
  if (entry.phase === "building") return true;
  entry.controller.abort();
  fail(entry);
  return true;
}

export function hasGet(id: string) {
  return entries.has(id);
}

export function enqueueGet(input: {
  item: ReviewedMod;
  appId?: string | undefined;
  router: AnyRouter;
  host: ReturnType<typeof useAdaptationHost>;
  catalog: readonly ReviewedMod[];
  install: (id: string, jobId: string) => Promise<void>;
  refresh: () => Promise<void>;
  latest: () => ReviewedMod | undefined;
}) {
  const { item, host } = input;
  const { id, appId } = item;
  const existing = entries.get(id);
  if (existing && pending(existing)) return existing.done;
  const inApp = input.appId === appId && activeEditor() === appId;
  const origin = captureAgentChatOrigin(appId);
  const location = input.router.state?.location;
  const editor = activeEditor();
  const fresh =
    !threadSelection.current && !selectedWorkspaceAppKey() && (inApp || (!input.appId && !editor));
  const environment = origin
    ? parseScopedThreadKey(origin.from)?.environmentId
    : fresh
      ? readPrimaryEnvironmentId()
      : null;
  const focus = typeof document === "undefined" ? null : document.activeElement;
  const surface = focus?.closest("main");
  // A Get never joins the conversation the user is in. Its recovery work gets a chat of its own.
  // The opening tab may still be resolving its thread when the user retries
  // from the Store. Keep its exact job, even after setup has been dismissed.
  // Cancelled attempts can still be draining and always need a new identity.
  const retry = existing?.phase === "failed" ? modJobStore.resume([id], existing.jobId) : undefined;
  const job = retry ?? modJobStore.begin([id], input.catalog);
  if (!job) return Promise.resolve();
  const opening = pendingAppSetup(appId, input.appId === appId ? job.id : undefined);
  const controller = new AbortController();
  const { signal } = controller;
  const previous = [...active].filter((other) => other.item.appId === appId);
  const entry: Entry = {
    item,
    jobId: job.id,
    controller,
    phase: "waiting",
    done: Promise.resolve(),
  };
  entries.set(id, entry);
  active.add(entry);
  const reveal = (thread: ScopedThreadRef) => {
    if (
      thread.environmentId !== environment ||
      readPrimaryEnvironmentId() !== environment ||
      activeEditor() !== editor ||
      input.router.state?.location !== location ||
      surface?.isConnected === false
    )
      return;
    if (origin) {
      if (!inApp || captureAgentChatOrigin(appId)?.from !== origin.from) return;
    } else if (!fresh || threadSelection.current || selectedWorkspaceAppKey()) return;
    if (
      typeof document !== "undefined" &&
      (document.hidden ||
        isEditableFocused() ||
        (document.activeElement !== document.body && document.activeElement !== focus))
    )
      return;
    // A fresh editor has no strip to copy. Keep its canvas beside the first conversation.
    if (!origin && inApp) showThreadTab(scopedThreadKey(thread), `editor:${appId}`, true);
    void openModChat(input.router, thread).catch(() => {});
  };
  const bind = (
    thread: ScopedThreadRef,
    asked: boolean,
    repairMessageId?: string,
    repairRequestId?: string,
  ) => {
    if (entries.get(id) !== entry || !pending(entry)) return;
    const firstTurn = asked && !entry.asked;
    entry.chat = thread;
    if (asked) {
      entry.asked = true;
      entry.phase = "preparing";
    }
    if (firstTurn) addAgentChatTab(thread, origin);
    modJobStore.patch(job.id, (j) => ({
      ...j,
      thread,
      asked,
      chat: "ready",
      repairMessageId,
      repairRequestId,
    }));
    notify();
    // Watch the first repair only while the originating app is still in front.
    // A follow-up in the same chat must never reopen a tab the person left.
    if (firstTurn) reveal(thread);
  };
  // A blocked explicit Get can still be discussed without dispatching a model
  // turn. Use the same in-flight conversation as the toast and never reopen on reload.
  async function showBlocker() {
    if (entry.phase !== "failed" || entry.asked || entries.get(id) !== entry) return;
    const blocked = modJobStore.get(entry.jobId);
    if (
      !blocked ||
      blocked.failure === "disk-space" ||
      blocked.failure === "network" ||
      blocked.failure === "stale-revision" ||
      blocked.failure === "operation-unavailable"
    )
      return;
    const existingThread = blocked.thread;
    const thread =
      existingThread ?? (await attachModJobChat(modJobStore, entry.jobId, modJobGateway, "get"));
    if (!thread || entries.get(id) !== entry || entry.phase !== "failed") return;
    const ref = thread as ScopedThreadRef;
    entry.chat = ref;
    if (!existingThread) addAgentChatTab(ref, origin);
    notify();
    if (!existingThread) reveal(ref);
  }
  const target = null;
  const agentReady = connected(host, null);
  // The installer combines compatible patches that arrive while the first
  // Excalidraw checkout is preparing. Keep agent turns and warm builds serial.
  if (appId === "excalidraw" && item.setupGB && !item.canAdapt)
    entry.submitted = Promise.withResolvers<void>();
  // Stock installs need no scratch thread. Open chat and Ask can still attach one explicitly.
  modJobStore.patch(job.id, (value) => (value.thread ? value : { ...value, chat: "on-demand" }));
  notify();
  async function execute() {
    await Promise.all(
      previous.map(async (other) => {
        if (entry.submitted && other.submitted && other.item.id !== id) {
          await other.submitted.promise;
          if (other.native && !other.controller.signal.aborted) return;
        }
        await other.done;
      }),
    );
    signal.throwIfAborted();
    entry.phase = "preparing";
    notify();
    if (!inApp) {
      const app = editors.find((candidate) => candidate.id === appId);
      if (!app || !(await (opening ?? acquireForMod(app, signal)))) {
        const reason = consumePrerequisiteError(appId);
        if (reason) entry.failure = reason;
        throw new Error(reason ?? "The app is not ready.");
      }
      signal.throwIfAborted();
    }
    const current = input.latest();
    if (!current || current.appId !== appId) throw new Error("The selection changed.");
    if (current.installed) return;
    if (!current.canAdapt) {
      entry.native = Promise.withResolvers<ReviewedMod>();
      entry.submittedToHost = false;
      const result = entry.native.promise;
      notify();
      const [row] = await Promise.all([
        result,
        input.install(id, entry.jobId).then(() => {
          entry.submittedToHost = true;
          entry.submitted?.resolve();
        }),
      ]);
      delete entry.native;
      if (row.installed) {
        await syncInstalledSourceApp(appId);
        return;
      }
      if (row.phase === "cancelled") controller.abort();
      if (!row.canAdapt) {
        // Only the installer supplies a display-safe error. Never copy a raw
        // provider response or the internal adaptation reason onto a card.
        if (row.phase === "failed") {
          entry.hostFailure = row.failure;
          if (row.error) entry.failure = row.error;
        }
        throw new Error("The install did not finish.");
      }
    }
    // A native conflict must re-read the state left by any earlier adaptation.
    if (entry.submitted) await Promise.all(previous.map((other) => other.done));
    signal.throwIfAborted();
    if (!agentReady) {
      entry.connectAI = true;
      requestConnectAi({
        context: m(msg("Connect AI to finish installing {name}"), { name: item.name }),
        onConnected: () => void enqueueGet(input),
      });
      throw new Error("Connect AI to continue.");
    }
    await applyReviewedGet(
      host,
      item,
      target,
      signal,
      (thread) => bind(thread, true),
      () => {
        entry.phase = "building";
        notify();
      },
    );
    noteModChanges([item]);
    window.dispatchEvent(new Event("launcher-source-updated"));
    await input.refresh();
  }
  entry.done = execute()
    .then(
      () => {
        if (entries.get(id) !== entry) return;
        entries.delete(id);
        modJobStore.patch(job.id, (j) => ({
          ...j,
          status: "succeeded",
          items: j.items.map((row) => ({ ...row, phase: "installed" })),
        }));
      },
      () => {
        fail(entry);
        void showBlocker();
      },
    )
    .finally(() => {
      entry.submitted?.resolve();
      active.delete(entry);
      notify();
    });
  return entry.done;
}
