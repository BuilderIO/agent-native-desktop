import { addAgentChatTab, captureAgentChatOrigin } from "~/chatSidebarTabs";
import { EnvironmentId, ThreadId, MessageId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { isProviderConnected } from "~/providerInstances";
import { reportUnusableAccount, visitProviderSettings } from "./providerSettingsReturn";
import { modLoadOutcome } from "./modLoad";
import { startModInstall } from "./modInstall";
import { closeConnectAi, requestConnectAi } from "~/lib/connectAi";
import {
  acquireForMod,
  activeEditor,
  consumePrerequisiteError,
  editors,
  noteModChanges,
  pendingAppSetup,
  waitForAppSetup,
  syncInstalledSourceApp,
} from "./library";
import {
  MOD_JOB_FAILURE_TEXT,
  classifyFailure,
  failureEvidence,
  errorDetail,
  modJobStore,
  repairFailure,
  RepairError,
  isRepairError,
  type HostAttempt,
  type ModJob,
} from "./modJobs";
import {
  applyReviewedGet,
  diagnoseReviewedGet,
  connected,
  modAccount,
  waitForModAccount,
  installTarget,
} from "./reviewedGet";
import { stillChosen, type HeldInstall } from "./savedInstalls";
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
  connectAI?: () => void;
  failure?: string;
  hostFailure?: ReviewedMod["failure"];
  native?: PromiseWithResolvers<ReviewedMod>;
  publishing?: boolean;
  attempt?: HostAttempt;
  repairError?: RepairError;
  submitted?: PromiseWithResolvers<void>;
  latest: () => ReviewedMod | undefined;
  shared?: Promise<void>;
  verified?: boolean;
  awaitingPaint?: boolean;
  reload?: boolean;
  diagnosis?: { started: boolean };
  session?: ReturnType<typeof startModInstall>;
  bind: (
    thread: ScopedThreadRef,
    asked: boolean,
    messageId?: string,
    requestId?: string,
    sibling?: boolean,
  ) => void;
  done: Promise<void>;
};

export type ModBatchItem = {
  readonly id: string;
  readonly name: string;
  readonly state: "pending" | "installing" | "installed" | "attention" | "cancelled";
};

export type ModBatch = {
  readonly appId: string;
  readonly items: readonly ModBatchItem[];
};

const entries = new Map<string, Entry>();
// A cancelled turn can still be finishing in its private copy. Serialize
// subsequent work until the writer has settled, even if the user retries.
const active = new Set<Entry>();
// The newest raw host status, so completion can record an Undo that landed while this queue was busy.
let lastHostStatus: ReviewedStatus | undefined;
const batches = new Map<string, ModBatch>();
const listeners = new Set<() => void>();
// Render from a snapshot, not the mutable queue. A failure or cancellation
// can arrive between catalog replies while the catalog rows retain identity.
let snapshot: ReadonlyMap<string, Readonly<Entry>> = new Map();
let batchSnapshot: ReadonlyMap<string, ModBatch> = new Map();
function notify() {
  snapshot = new Map(Array.from(entries, ([id, entry]) => [id, { ...entry }]));
  batchSnapshot = new Map(
    Array.from(batches, ([appId, batch]) => [
      appId,
      { appId: batch.appId, items: batch.items.map((item) => ({ ...item })) },
    ]),
  );
  for (const listener of listeners) listener();
}

function recordBatchItem(
  appId: string,
  item: Pick<ReviewedMod, "id" | "name">,
  state: ModBatchItem["state"],
) {
  const current = batches.get(appId);
  if (state === "pending") {
    const keep =
      current &&
      (current.items.some((entry) => entry.state === "pending" || entry.state === "installing") ||
        current.items.some((entry) => entry.id === item.id));
    if (keep) {
      const exists = current.items.some((entry) => entry.id === item.id);
      batches.set(appId, {
        appId,
        items: exists
          ? current.items.map((entry) =>
              entry.id === item.id ? { ...entry, name: item.name, state } : entry,
            )
          : [...current.items, { id: item.id, name: item.name, state }],
      });
    } else {
      batches.set(appId, { appId, items: [{ id: item.id, name: item.name, state }] });
    }
    return;
  }
  if (!current?.items.some((entry) => entry.id === item.id)) return;
  batches.set(appId, {
    appId,
    items: current.items.map((entry) => (entry.id === item.id ? { ...entry, state } : entry)),
  });
}

export function subscribeToGets(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const getQueueSnapshot = () => snapshot;
export function getModBatch(appId: string): ModBatch | undefined {
  return batchSnapshot.get(appId);
}
export function clearModBatch(appId: string) {
  if (batches.delete(appId)) notify();
}
// Forget only the verified removal. Other selections in the same Get remain live.
export function forgetModGet(appId: string, id: string) {
  const entry = entries.get(id);
  if (entry && pending(entry)) return;
  if (entry?.item.appId === appId) entries.delete(id);
  const batch = batches.get(appId);
  if (batch?.items.some((item) => item.id === id)) {
    const items = batch.items.filter((item) => item.id !== id);
    if (items.length) batches.set(appId, { appId, items });
    else batches.delete(appId);
  }
  notify();
}
// The host has removed the app and its mod receipts. Drop local Retry overlays,
// retaining chat history without offering a retry against a deleted checkout.
export function forgetAppGets(appId: string) {
  batches.delete(appId);
  for (const [id, entry] of entries) {
    if (entry.item.appId === appId && !pending(entry)) entries.delete(id);
  }
  for (const job of modJobStore.list()) {
    if (
      job.status !== "running" &&
      !job.superseded &&
      job.items.some((item) => item.appId === appId)
    ) {
      modJobStore.patch(job.id, (previous) => ({ ...previous, superseded: true }));
    }
  }
  notify();
}

export function hasPendingGets(appId: string, scope: "all" | "writes" = "all") {
  return [...active].some(
    (entry) => entry.item.appId === appId && (scope === "all" || !entry.awaitingPaint),
  );
}

function accepted(entry: Readonly<Entry>) {
  return entry.attempt?.phase !== "submitting" ? entry.attempt : undefined;
}

export function isStoppingGet(entry: Readonly<Entry>) {
  return pending(entry) && entry.controller.signal.aborted && !entry.publishing;
}

function pending(entry: Readonly<Entry>) {
  return entry.phase !== "failed" && entry.phase !== "cancelled";
}

type UpdateTicket = {
  id: string;
  done: PromiseWithResolvers<void>;
  idle: () => Promise<void>;
  run: (accepted: (attemptId: string) => void) => Promise<void>;
  finish?: ((attemptId: string) => Promise<void>) | undefined;
  state:
    | { phase: "waiting" }
    | { phase: "submitted"; attemptId?: string }
    | { phase: "cancelled" }
    | { phase: "done"; result: "settled" | "rejected" };
};

const updates: UpdateTicket[] = [];

function dequeue(ticket: UpdateTicket) {
  const index = updates.indexOf(ticket);
  if (index < 0) return;
  updates.splice(index, 1);
  if (index === 0 && updates[0]) void submitUpdate(updates[0]);
  notify();
}

async function submitUpdate(ticket: UpdateTicket) {
  try {
    await ticket.idle();
    if (updates[0] !== ticket || ticket.state.phase !== "waiting") return;
    ticket.state = { phase: "submitted" };
    notify();
    await ticket.run((attemptId) => {
      ticket.state = { phase: "submitted", attemptId };
    });
    await ticket.idle();
    const { attemptId } = ticket.state;
    ticket.state = { phase: "done", result: "settled" };
    ticket.done.resolve(attemptId && ticket.finish ? ticket.finish(attemptId) : undefined);
  } catch (error) {
    ticket.state = { phase: "done", result: "rejected" };
    ticket.done.reject(error);
  } finally {
    dequeue(ticket);
  }
}

export function enqueueUpdate(
  id: string,
  idle: UpdateTicket["idle"],
  run: UpdateTicket["run"],
  finish?: UpdateTicket["finish"],
) {
  const existing = updates.find((ticket) => ticket.id === id);
  if (existing) return existing.done.promise;
  const ticket: UpdateTicket = {
    id,
    idle,
    run,
    finish,
    state: { phase: "waiting" },
    done: Promise.withResolvers<void>(),
  };
  updates.push(ticket);
  if (updates.length === 1) void submitUpdate(ticket);
  notify();
  return ticket.done.promise;
}

export function cancelUpdate(id: string) {
  const ticket = updates.find((item) => item.id === id && item.state.phase === "waiting");
  if (!ticket) return false;
  ticket.state = { phase: "cancelled" };
  ticket.done.resolve();
  dequeue(ticket);
  return true;
}

export function getRow(item: ReviewedMod, queue: typeof snapshot): ReviewedMod {
  const entry = queue.get(item.id);
  if (updates.some((ticket) => ticket.id === item.id && ticket.state.phase === "waiting") && !entry)
    return { ...item, phase: "waiting", operation: "update", canAdapt: false };
  if (item.installed && (!entry?.item.installed || !item.updateAvailable)) return item;
  if (!entry) {
    if (!item.canAdapt) return item;
    const { error: _error, disabledReason: _disabled, ...available } = item;
    return available;
  }
  const { error: _error, failure: _failure, disabledReason: _disabled, attempt, ...base } = item;

  return {
    ...base,
    ...(entry.session && { installChat: true }),
    ...(accepted(entry) && attempt && { attempt }),
    phase:
      entry.native && (item.phase === "waiting" || item.phase === "building")
        ? item.phase
        : entry.phase,
    ...((entry.publishing || (entry.phase === "building" && !entry.native)) && { applying: true }),
    ...(isStoppingGet(entry) && { stopping: true }),
    operation: entry.item.installed ? "update" : "install",
    canAdapt: false,
    ...(entry.chat && (entry.asked || entry.phase === "failed") && { adaptationChat: entry.chat }),
    ...(entry.connectAI
      ? { connectAI: true, error: m(msg("Connect AI")) }
      : entry.phase === "failed" && {
          ...(entry.hostFailure && { failure: entry.hostFailure }),
          error: entry.repairError?.message ?? entry.failure ?? m(MOD_JOB_FAILURE_TEXT.unknown),
        }),
  };
}

// True when the user cancelled this Get while its request was still on its way to the host.
export function markGetSubmitted(id: string, attemptId?: string) {
  const entry = entries.get(id);
  if (entry) {
    entry.attempt = {
      phase: entry.controller.signal.aborted ? "cancel-requested" : "accepted",
      attemptId,
    };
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

function matchesInstall(entry: Entry, row: ReviewedMod) {
  const id = accepted(entry)?.attemptId;
  return (
    !!id &&
    row.appId === entry.item.appId &&
    row.attempt?.id === id &&
    row.attempt.requestedId === entry.item.id &&
    row.attempt.operation === "install"
  );
}

// A pending build in the Cancel reply has crossed the publication boundary.
// An ordinary poll can race the request and cannot establish that refusal.
export function observeGetCancel(id: string, status: ReviewedStatus) {
  const entry = entries.get(id);
  if (!entry?.native || entry.attempt?.phase !== "cancel-requested") return;
  const row = status.items.find((item) => item.id === id);
  if (row?.phase === "building" && row.attempt?.phase === "pending" && matchesInstall(entry, row)) {
    entry.publishing = true;
    notify();
  }
}

function undoneSinceSuccess(except: string) {
  const rows = lastHostStatus?.items ?? [];
  return modJobStore
    .list()
    .some(
      (job) =>
        job.id !== except &&
        job.status === "succeeded" &&
        !job.superseded &&
        job.items.some((item) =>
          rows.some(
            (row) =>
              row.appId === item.appId &&
              row.id === item.id &&
              row.phase === "idle" &&
              row.installed === false,
          ),
        ),
    );
}

// The installer reports conflicts asynchronously. Continue only an explicit
// click from this renderer, never a historical failure or a card mounting.
export function observeGets(status: ReviewedStatus) {
  lastHostStatus = status;
  for (const entry of entries.values()) {
    const attempt = accepted(entry);
    const row = status.items.find((item) => item.id === entry.item.id);
    // This card now shows a Roll back. A finished Get, even one that never reached the host, must
    // not cover its progress or take its Retry.
    if (row?.operation === "undo" && !pending(entry)) {
      entries.delete(entry.item.id);
      notify();
      continue;
    }
    if (status.snapshot && !attempt) continue;
    // A retry in another window owns its own outcome and any recovery chat.
    if (attempt?.attemptId && row?.attempt && attempt.attemptId !== row.attempt.id) {
      if (entry.native || (pending(entry) && entry.phase !== "building")) {
        entry.controller.abort();
        entry.native?.reject(new Error("The install was superseded."));
        fail(entry);
      }
      if (!pending(entry)) {
        entries.delete(entry.item.id);
        notify();
      }
      continue;
    }
    if (!entry.native || attempt?.phase === "finished") continue;
    // Busy is global. Only an exact host receipt rules out a late commit before idle.
    const finalCancellation =
      row?.phase === "cancelled" &&
      row.finalCancellation === true &&
      row.attempt?.phase === "cancelled" &&
      matchesInstall(entry, row);
    if (
      row &&
      (row.installed ||
        (row.phase === "cancelled"
          ? !status.busy || finalCancellation
          : row.canAdapt || row.phase === "failed"))
    ) {
      entry.attempt = {
        phase: "finished",
        attemptId: attempt?.attemptId ?? row.attempt?.id,
        result: row.installed ? "installed" : row.phase === "cancelled" ? "cancelled" : "failed",
      };
      entry.native.resolve(row);
      if (finalCancellation && !row.installed) {
        entry.controller.abort();
        fail(entry);
      }
    } else if (!status.busy && attempt) {
      entry.native.reject(new Error("The install did not finish."));
    }
  }
  return {
    ...status,
    items: status.items
      .filter((item) => !status.snapshot || entries.get(item.id)?.attempt?.phase !== "submitting")
      .map((item) => getRow(item, entries)),
    busy: status.busy || [...entries.values()].some(pending),
  };
}

function fail(entry: Entry) {
  if (entries.get(entry.item.id) !== entry || !pending(entry)) return;
  const phase = entry.controller.signal.aborted ? "cancelled" : "failed";
  entry.phase = phase;
  recordBatchItem(entry.item.appId, entry.item, phase === "cancelled" ? "cancelled" : "attention");
  delete entry.native;
  const repair = phase === "failed" ? entry.repairError : undefined;
  const failure = repair
    ? "unknown"
    : phase === "failed"
      ? (entry.hostFailure?.kind ?? classifyFailure(entry.failure))
      : undefined;
  const detail = phase === "failed" ? errorDetail(repair?.message ?? entry.failure) : undefined;
  // A repair failure has its own reason; the host's step belongs only to the host's failure.
  const evidence = !repair && phase === "failed" ? failureEvidence(entry.hostFailure) : undefined;
  modJobStore.patch(entry.jobId, (j) => ({
    ...j,
    status: phase,
    repair: repair
      ? repair.kind === "needs-account"
        ? { phase: "needs-account" }
        : { phase: "failed", kind: repair.kind }
      : undefined,
    updatedAt: Date.now(),
    ...(failure ? { failure } : {}),
    ...(detail ? { detail } : {}),
    items: j.items.map((row) => ({
      ...row,
      phase,
      ...(failure ? { failure } : {}),
      ...(evidence ? { failureEvidence: evidence } : {}),
      ...(detail ? { detail } : {}),
    })),
  }));
  notify();
}

export function cancelGet(id: string) {
  const entry = entries.get(id);
  if (!entry || !pending(entry)) return false;
  if (entry.controller.signal.aborted) return true;
  if (entry.native) {
    if (entry.attempt?.phase === "accepted") {
      entry.attempt = { ...entry.attempt, phase: "cancel-requested" };
    }
    entry.controller.abort();
    notify();
    return false;
  }
  if (entry.phase === "building") return true;
  entry.controller.abort();
  if (entry.shared) notify();
  else fail(entry);
  return true;
}

function latestRepair(id: string) {
  const last = modJobStore.list().find((job) => job.items.some((row) => row.id === id));
  if (
    last?.kind !== "install" ||
    last.superseded ||
    last.items.length !== 1 ||
    (last.status !== "failed" && last.status !== "running") ||
    !last.thread ||
    !last.repairMessageId ||
    !last.repairRequestId
  )
    return;
  return {
    job: last,
    ref: {
      environmentId: EnvironmentId.make(last.thread.environmentId),
      threadId: ThreadId.make(last.thread.threadId),
    },
    messageId: MessageId.make(last.repairMessageId),
    requestId: last.repairRequestId,
  };
}

export function hasGet(id: string) {
  return entries.has(id) || !!latestRepair(id);
}

type GetInput = {
  item: ReviewedMod;
  /** An app tool keeps the originating conversation in front. */
  background?: boolean;
  /** Supplied by Store and in-app Get. Agent tools already hold their own authorization. */
  cancelNative?: () => void;
  appId?: string | undefined;
  router: AnyRouter;
  host: ReturnType<typeof useAdaptationHost>;
  /** The saved Get this one continues after a restart. */
  resume?: HeldInstall | undefined;
  provider?: ProviderInstanceId | undefined;
  diagnosisAttempt?: string | undefined;
  catalog: readonly ReviewedMod[];
  refresh: () => Promise<void>;
  latest: () => ReviewedMod | undefined;
} & (
  | { install: (id: string, jobId: string) => Promise<void>; update?: never }
  | {
      update: {
        job: ModJob;
        thread?: ScopedThreadRef;
        claim: (thread: ScopedThreadRef) => Promise<boolean>;
      };
      install?: never;
    }
);

async function submitNative(
  input: Extract<GetInput, { update?: never }>,
  entry: Entry,
  current: ReviewedMod,
) {
  const { id } = current;
  const { signal } = entry.controller;
  const native = Promise.withResolvers<ReviewedMod>();
  entry.native = native;
  entry.attempt = { phase: "submitting", jobId: entry.jobId };
  notify();
  try {
    const [row] = await Promise.all([
      native.promise,
      input.install(id, entry.jobId).then(() => {
        if (!accepted(entry)) markGetSubmitted(id);
        entry.submitted?.resolve();
      }),
    ]);
    return row;
  } catch (error) {
    signal.throwIfAborted();
    // An idle acknowledgement can precede the final catalog row. Never
    // attribute an earlier attempt's conflict to a rejected submission.
    const attemptId = !entry.failure && accepted(entry)?.attemptId;
    entry.failure ??= "The install status could not be verified.";
    await input.refresh();
    const fresh = input.latest();
    if (
      !fresh ||
      fresh === current ||
      !attemptId ||
      attemptId !== fresh.attempt?.id ||
      fresh.attempt.requestedId !== id ||
      fresh.attempt.operation !== "install"
    )
      throw error;
    delete entry.failure;
    return fresh;
  } finally {
    delete entry.native;
  }
}

function connectForGet(input: GetInput, entry: Entry, diagnosisAttempt: string | undefined) {
  const { item, host } = input;
  const { id } = item;
  const { signal } = entry.controller;
  // Reopening the account picker invalidates a previous model-list wait.
  let generation = 0;
  entry.connectAI = () => {
    if (entries.get(id) !== entry || signal.aborted) return;
    const current = ++generation;
    const stale = () => current !== generation || entries.get(id) !== entry || signal.aborted;
    const use = (provider: ProviderInstanceId | undefined) => {
      if (!provider || stale()) return;
      const resume = () => {
        const next = { ...host, config: host.currentConfig() };
        if (connected(next, null, provider))
          void enqueueGet({
            ...input,
            host: next,
            provider,
            diagnosisAttempt,
          });
      };
      if (connected({ ...host, config: host.currentConfig() }, null, provider)) resume();
      else
        void waitForModAccount(host, provider, signal).then((ready) => {
          if (stale()) return;
          if (ready) resume();
          else if (host.localId) reportUnusableAccount(host.localId, provider, input.router);
        });
    };
    requestConnectAi({
      ...(host.localId && { environmentId: host.localId }),
      context: m(msg`Connect AI to finish installing ${{ name: item.name }}`),
      onMoreProviders(router) {
        const { localId } = host;
        closeConnectAi();
        if (!localId) return void router.navigate({ to: "/settings/providers" });
        const preferred = () => modAccount({ ...host, config: host.currentConfig() });
        const original = preferred();
        visitProviderSettings({
          router,
          environmentId: localId,
          signal,
          changed() {
            const now = preferred();
            return now === original ? undefined : now;
          },
          answer: (provider) => use(provider),
        });
      },
      onConnected: (plan, selection, instanceIdWithoutModel?: ProviderInstanceId) => {
        const config = host.currentConfig();
        if (!config) return;
        const driver = plan === "chatgpt" ? "codex" : plan === "claude" ? "claudeAgent" : undefined;
        const candidates = config.providers.filter(
          (p) => p.driver === driver && p.enabled && isProviderConnected(p),
        );
        use(
          selection?.instanceId ??
            instanceIdWithoutModel ??
            (candidates.length === 1 ? candidates[0]?.instanceId : undefined),
        );
      },
    });
  };
  entry.connectAI();
}

// An unknown failure can offer repair on the original attempt. A new Get
// should try the installer again, even when that offer is still on the card.
function requiresAdaptation(row: ReviewedMod) {
  return row.canAdapt && !(row.phase === "failed" && row.failure?.kind === "unknown");
}

export function enqueueGet(input: GetInput) {
  const { item, host } = input;
  const { id, appId } = item;
  const existing = entries.get(id);
  if (existing && pending(existing)) return existing.done;
  const inApp = input.appId === appId && activeEditor() === appId;
  const origin = inApp ? captureAgentChatOrigin(appId) : null;
  // The opening tab may still be resolving its thread when the user retries
  // from the Store. Keep its exact job, even after setup has been dismissed.
  // Cancelled attempts can still be draining and always need a new identity.
  const prior = input.update || input.cancelNative ? undefined : latestRepair(id);
  if (prior && prior.job.items[0]?.appId !== appId) return Promise.resolve();
  const last = modJobStore.latestInstall(item);
  const connecting =
    last && !last.superseded && last.status === "failed" && last.repair?.phase === "needs-account"
      ? last
      : undefined;
  const previousAttempt =
    input.update?.job.items[0]?.attemptId ??
    prior?.job.items[0]?.attemptId ??
    input.diagnosisAttempt ??
    connecting?.items[0]?.attemptId;
  if (previousAttempt && input.latest()?.attempt?.id !== previousAttempt) return Promise.resolve();
  const retryJob =
    input.cancelNative && last?.status === "failed" && !last.superseded ? last : undefined;
  const retry = input.update
    ? undefined
    : retryJob
      ? modJobStore.resume([id], retryJob.id)
      : prior?.job.status === "running"
        ? prior.job
        : existing?.phase === "failed" || prior || connecting
          ? modJobStore.resume([id], prior?.job.id ?? connecting?.id ?? existing?.jobId)
          : undefined;
  // A stale Retry must not fall through to a new Get after another window settled it.
  if (!input.update && retryJob && !retry) return input.refresh();
  const job = input.update?.job ?? retry ?? modJobStore.begin([id], input.catalog);
  if (!job) return Promise.resolve();
  const opening = pendingAppSetup(appId, input.appId === appId ? job.id : undefined);
  const controller = new AbortController();
  const { signal } = controller;
  const previous = [...active].filter(
    (other) => other.item.appId === appId && !other.awaitingPaint,
  );
  const entry: Entry = {
    item,
    jobId: job.id,
    ...(previousAttempt && {
      attempt: { phase: "finished", attemptId: previousAttempt, result: "failed" } as const,
    }),
    controller,
    phase: "waiting",
    latest: input.latest,
    bind,
    done: Promise.resolve(),
  };
  entries.set(id, entry);
  active.add(entry);
  recordBatchItem(appId, item, "pending");
  function bind(
    thread: ScopedThreadRef,
    asked: boolean,
    repairMessageId?: string,
    repairRequestId?: string,
    sibling = false,
  ) {
    if (entries.get(id) !== entry || !pending(entry)) return;
    const firstTurn = !entry.chat;
    entry.chat = thread;
    if (asked) {
      entry.asked = true;
      entry.phase = "preparing";
    }
    if (firstTurn && !sibling && !input.background && !entry.session)
      addAgentChatTab(thread, origin);
    modJobStore.patch(entry.jobId, (j) => ({
      ...j,
      thread,
      ...(!asked && { installChat: true }),
      asked,
      chat: "ready",
      repairMessageId,
      repairRequestId,
      ...(repairRequestId && { repair: { phase: "repairing" as const } }),
    }));
    notify();
  }
  // Keep the legacy cold checkout optimization. Warm overlap requires explicit
  // host support for per-item outcomes and cancellation within a shared build.
  if (
    !prior &&
    !previousAttempt &&
    !requiresAdaptation(item) &&
    (item.canBatch || (appId === "excalidraw" && item.setupGB))
  )
    entry.submitted = Promise.withResolvers<void>();
  if (input.cancelNative) {
    const cancel = () => {
      if (entries.get(id) === entry && pending(entry) && !cancelGet(id)) input.cancelNative?.();
    };
    entry.session = startModInstall(appId, id, item.name, input.router, {
      fromEditor: inApp,
      sourceMod: true,
      resume: input.resume,
      batchable: !!entry.submitted && item.canBatch === true && !input.update,
      cancel,
      signal,
    });
    void entry.session.thread.then((ref) => {
      if (ref && !signal.aborted) bind(ref, false, undefined, undefined, true);
    });
  }
  const session = entry.session;
  modJobStore.patch(job.id, (value) => ({
    ...value,
    ...(session && { installChat: true }),
    ...(input.update && {
      status: "running" as const,
      repair: { phase: "repairing" as const },
      failure: undefined,
      detail: undefined,
    }),
    ...(!value.thread && { chat: "on-demand" as const }),
    ...(previousAttempt && {
      items: value.items.map((row) => ({
        ...row,
        attemptId: previousAttempt,
        ...(input.update && {
          phase: "preparing" as const,
          failure: undefined,
          failureEvidence: undefined,
          detail: undefined,
        }),
      })),
    }),
  }));
  notify();
  function verified(member: Entry) {
    const row = member.latest();
    const attemptId = accepted(member)?.attemptId;
    return (
      !!row?.installed &&
      row.id === member.item.id &&
      row.appId === appId &&
      (!attemptId || !row.attempt || matchesInstall(member, row))
    );
  }
  /** Another install can hold this one back for longer than a continued choice lasts. */
  async function stillInTime() {
    if (!signal.aborted && !(await stillChosen(input.resume))) controller.abort();
    signal.throwIfAborted();
  }
  async function execute() {
    if (session) {
      const reply = await session.claimed;
      if (session.signal.aborted) controller.abort();
      signal.throwIfAborted();
      if (!reply) {
        // The turn ended without claiming this Get. No installer ran to verify.
        entry.failure = "The install stopped before any changes were applied.";
        throw new RepairError({ kind: "stopped" });
      }
    }
    if (
      !session &&
      !input.update?.thread &&
      requiresAdaptation(item) &&
      !prior &&
      !connected(host, null, input.provider)
    )
      throw new RepairError({ kind: "needs-account" });
    await Promise.all(
      previous.map(async (other) => {
        if (entry.submitted && other.item.id !== id) {
          await other.submitted?.promise;
          return;
        }
        await other.done;
      }),
    );
    await stillInTime();
    entry.phase = "preparing";
    recordBatchItem(appId, item, "installing");
    notify();
    if (!inApp && !input.update) {
      if (opening) {
        // The Store owns setup errors. Mods that never reached the installer can be retried.
        if (!(await waitForAppSetup(opening, signal))) controller.abort();
      } else {
        const app = editors.find((candidate) => candidate.id === appId);
        if (!app || !(await acquireForMod(app, signal, { authorized: true }))) {
          const reason = consumePrerequisiteError(appId);
          if (reason) entry.failure = reason;
          throw new Error(reason ?? "The app is not ready.");
        }
      }
      await stillInTime();
    }
    signal.throwIfAborted();
    const current = input.latest();
    if (!current || current.id !== id || current.appId !== appId)
      throw new Error("The selection changed.");
    if (current.installed && !input.update) return;
    let row = current;
    if (!input.update && !requiresAdaptation(current) && !prior && !previousAttempt) {
      row = await submitNative(input, entry, current);
      if (row.id !== id || row.appId !== appId) throw new Error("The selection changed.");
      if (row.installed) {
        await syncInstalledSourceApp(appId);
        return;
      }
      if (row.phase === "cancelled") controller.abort();
    }
    signal.throwIfAborted();
    const nativeId = accepted(entry)?.attemptId;
    const unknown =
      !row.canAdapt && row.phase === "failed" && row.failure?.kind === "unknown" && nativeId;
    if (entry.shared) return entry.shared;
    if (!row.canAdapt && !unknown && !prior) {
      if (row.phase === "failed") {
        entry.hostFailure = row.failure;
        if (row.error) entry.failure = row.error;
      }
      entry.failure ??= "The install status could not be verified.";
      throw new Error(entry.failure);
    }
    // Only agent copies depend on the previous repair. A native Get can run
    // while a private copy waits for a provider or user approval.
    const available =
      !!session || !!input.update?.thread || !!prior || connected(host, null, input.provider);
    if (entry.submitted && previous.length && available)
      await Promise.all(
        previous.filter((other) => !other.controller.signal.aborted).map((other) => other.done),
      );
    signal.throwIfAborted();
    if (entry.shared) return entry.shared;
    if (unknown) await input.refresh();
    signal.throwIfAborted();
    const latest = input.latest();
    if (
      !latest ||
      latest.id !== id ||
      latest.appId !== appId ||
      (nativeId && latest.attempt?.id !== nativeId)
    )
      throw new Error("The selection changed.");
    if (latest.installed && !input.update) return;
    const operation = input.update ? "update" : "install";
    if (
      latest.attempt &&
      (latest.attempt.operation !== operation ||
        latest.attempt.requestedId !== id ||
        latest.attempt.phase !== "failed")
    )
      throw new Error("The selection changed.");
    const diagnosis =
      unknown &&
      latest !== row &&
      latest.canDiagnose &&
      latest.attempt?.operation === "install" &&
      latest.attempt.requestedId === id &&
      latest.attempt.phase === "failed" &&
      latest.phase === "failed" &&
      latest.failure?.kind === "unknown";
    if (
      !diagnosis &&
      ((!latest.canAdapt && !prior) ||
        (latest.operation && latest.operation !== operation) ||
        latest.phase === "cancelled" ||
        (latest.failure && latest.failure.kind !== "conflict" && !latest.selection && !prior))
    ) {
      entry.hostFailure = latest.failure;
      entry.failure = latest.error ?? "The install status could not be verified.";
      throw new Error(entry.failure);
    }
    if (latest.attempt && !nativeId) {
      const attemptId = latest.attempt.id;
      entry.attempt = { phase: "finished", attemptId, result: "failed" };
      modJobStore.patch(entry.jobId, (j) => ({
        ...j,
        items: j.items.map((row) => ({ ...row, attemptId })),
      }));
    }
    if (!available) {
      throw new RepairError({ kind: "needs-account" });
    }
    const group =
      !prior && nativeId && latest.selection
        ? [...active].filter((other) => {
            const live = other.latest();
            return (
              other.item.appId === appId &&
              latest.selection?.includes(other.item.id) &&
              pending(other) &&
              !other.controller.signal.aborted &&
              !other.shared &&
              live?.attempt?.phase === "failed" &&
              live.attempt.operation === "install" &&
              live.attempt.id === accepted(other)?.attemptId &&
              live.attempt.requestedId === other.item.id &&
              live.canAdapt &&
              !live.installed
            );
          })
        : [entry];
    if (!group.includes(entry)) throw new RepairError({ kind: "stopped" });
    const selected = [entry, ...group.filter((other) => other !== entry)];
    const names = selected.map((e) => e.item.name).join(", ");
    const combined = AbortSignal.any(selected.map((e) => e.controller.signal));
    const installSelection = async () => {
      for (const member of selected)
        modJobStore.patch(member.jobId, (j) => ({ ...j, repair: { phase: "repairing" } }));
      if (session && !(await session.continueInChat())) throw new RepairError({ kind: "stopped" });
      // An install the desktop already tried is under way. A copy it never tried starts only here.
      if (!nativeId) await stillInTime();
      combined.throwIfAborted();
      const liveHost =
        session || input.update?.thread ? { ...host, config: host.currentConfig() } : host;
      const bound = input.update?.thread;
      const ref = bound ?? (await session?.thread);
      if (session && !ref) throw new RepairError({ kind: "stopped" });
      const target = ref ? await installTarget(liveHost, ref, combined) : null;
      if (bound && !(await input.update!.claim(bound))) throw new RepairError({ kind: "stopped" });
      combined.throwIfAborted();
      await applyReviewedGet(
        liveHost,
        {
          ...latest,
          name: names,
          description: selected
            .map((e) => e.item.description)
            .filter(Boolean)
            .join("\n"),
          ...(latest.selection && !prior && { selection: selected.map((e) => e.item.id) }),
        },
        target,
        combined,
        (thread, messageId, requestId) => {
          for (const member of selected)
            member.bind(thread, true, messageId, requestId, member !== entry);
        },
        () => {
          for (const member of selected) {
            member.phase = "building";
            modJobStore.patch(member.jobId, (j) => ({ ...j, repair: { phase: "applying" } }));
          }
          notify();
        },
        prior,
        input.provider,
        input.update?.claim,
      ).catch((error: unknown) => {
        throw repairFailure(error);
      });
      combined.throwIfAborted();
      await input.refresh();
      if (bound) {
        const updated = input.latest();
        if (!updated?.installed || updated.updateAvailable || updated.appId !== appId)
          throw new RepairError({ kind: "unapplied" });
      }
      // A shared build can publish some items before another one fails.
      // Verify each exact receipt independently, including a late catalog update.
      const check = !input.update && (session || diagnosis || latest.selection);
      if (check && session && selected.some((member) => !verified(member))) await input.refresh();
      const applied = check ? selected.filter(verified) : selected;
      for (const member of selected) member.verified = applied.includes(member);
      if (!applied.length) return;
      if (!inApp && !input.update) {
        await syncInstalledSourceApp(appId);
      }
      noteModChanges(input.update ? [{ ...item, update: true }] : applied.map((e) => e.item));
      window.dispatchEvent(new Event("launcher-source-updated"));
    };
    const shared = installSelection();
    const report = { started: false };
    for (const member of selected) {
      member.shared = shared;
      member.diagnosis = report;
    }
    return shared;
  }
  entry.done = execute()
    .then(() => {
      if (entry.verified === false) throw new RepairError({ kind: "unapplied" });
    })
    .catch(async (error: unknown) => {
      if (!session || signal.aborted || entries.get(id) !== entry) throw error;
      const blocker = entry.hostFailure?.kind;
      if (blocker === "mailcraft-running" || blocker === "app-update-required") {
        const reply = await session.claimed;
        reply?.(
          "failed",
          blocker === "app-update-required"
            ? "The installed app version does not support this mod. Ask the user to update the app, then retry. Do not repair or close the app."
            : "Ask the user to quit MailCraft so it can save their work, then retry. Do not repair or close the app.",
        );
        throw error;
      }
      // Missing acknowledgements and stale catalog revisions never authorize a
      // second write. Reconcile against the host before asking for a diagnosis.
      if (
        !entry.shared &&
        (input.latest()?.phase !== "failed" || input.latest()?.failure?.kind === "stale-revision")
      ) {
        await input.refresh();
        if (!signal.aborted && verified(entry)) {
          await syncInstalledSourceApp(appId);
          return;
        }
      }
      const latest = input.latest();
      if (
        !latest ||
        latest.appId !== appId ||
        latest.id !== id ||
        latest.installed ||
        latest.phase === "cancelled" ||
        (accepted(entry)?.attemptId && !matchesInstall(entry, latest))
      )
        throw error;
      if (entry.shared && entry.verified === undefined && isRepairError(error))
        entry.repairError = error;
      fail(entry);
      if (
        !entry.chat ||
        !(await session.continueInChat()) ||
        signal.aborted ||
        entries.get(id) !== entry
      )
        throw error;
      const thread = entry.chat;
      const job = modJobStore.get(entry.jobId);
      if (
        job?.thread?.threadId !== thread.threadId ||
        job.thread.environmentId !== thread.environmentId
      )
        throw error;
      if (entry.diagnosis?.started) throw error;
      if (entry.diagnosis) entry.diagnosis.started = true;
      await diagnoseReviewedGet(
        { ...host, config: host.currentConfig() },
        latest,
        input.catalog,
        entry.jobId,
        signal,
        () => modJobStore.patch(entry.jobId, (value) => ({ ...value, asked: true })),
        undefined,
        async (ref) =>
          entries.get(id) === entry &&
          !input.latest()?.installed &&
          ref.threadId === thread.threadId &&
          ref.environmentId === thread.environmentId,
      );
      throw error;
    })
    .then(
      async () => {
        if (session) {
          // The board refreshes only after the last writer leaves. Keep the
          // receipt pending, but don't make the refresh wait for its own answer.
          if (appId === "excalidraw") {
            entry.awaitingPaint = true;
            notify();
          }
          entry.reload =
            (await modLoadOutcome(appId, id, !hasPendingGets(appId, "writes")).catch(
              () => "reload",
            )) === "reload";
        }
        if (entries.get(id) !== entry) return;
        entries.delete(id);
        // A removal may have settled in another window while the guest was loading.
        const removed = session && !input.update && input.latest()?.installed === false;
        modJobStore.patch(job.id, (j) => {
          if (j.superseded || removed) {
            entry.phase = "cancelled";
            if (j.superseded) return j;
            return {
              ...j,
              status: j.status === "running" ? "cancelled" : j.status,
              superseded: true,
            };
          }
          return {
            ...j,
            status: "succeeded",
            updatedAt: Date.now(),
            repair: j.repair ? { phase: "installed" } : undefined,
            items: j.items.map((row) => ({ ...row, phase: "installed" })),
          };
        });
        recordBatchItem(appId, item, entry.phase === "cancelled" ? "cancelled" : "installed");
      },
      (error: unknown) => {
        if (!session && isRepairError(error) && !signal.aborted) {
          entry.repairError = error;
          if (error.kind === "needs-account" && !entry.connectAI) {
            connectForGet(input, entry, accepted(entry)?.attemptId);
          }
        }
        fail(entry);
      },
    )
    .finally(() => {
      entry.submitted?.resolve();
      session?.finish(
        entry.phase === "cancelled"
          ? "cancelled"
          : entry.phase === "failed"
            ? "unverified"
            : entry.reload
              ? "reload"
              : "installed",
      );
      active.delete(entry);
      notify();
      // Busy is global, so an Undo that landed during this add was deferred. Observe the host once the queue is idle.
      if (![...entries.values()].some(pending) && undoneSinceSuccess(entry.jobId))
        void Promise.resolve(input.refresh()).catch(() => {});
    });
  return entry.done;
}
