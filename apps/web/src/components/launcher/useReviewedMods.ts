import type {
  ReviewedAttempt,
  ReviewedCommand,
  ReviewedSnapshot,
  ReviewedFailure,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { removeWithRecovery, type RemovalStatus } from "./removalRecovery";
import { useAdaptationHost } from "./useAdaptationHost";
import { diagnoseReviewedGet } from "./reviewedGet";
import {
  cancelGet,
  cancelUpdate,
  enqueueGet,
  enqueueUpdate,
  forgetModGet,
  getQueueSnapshot,
  getRow,
  hasGet,
  markGetSubmitted,
  observeGetCancel,
  observeGets,
  rejectGetSubmission,
  subscribeToGets,
} from "./reviewedGetQueue";

export type ReviewedMod = {
  installChat?: boolean;
  adaptationChat?: ScopedThreadRef;
  diagnosisThread?: ScopedThreadRef;
  connectAI?: boolean;
  applying?: boolean;
  stopping?: boolean;
  finalCancellation?: true;
  id: string;
  appId: string;
  name: string;
  description: string;
  setupGB?: number;
  canAdapt?: boolean;
  canBatch?: boolean;
  selection?: readonly string[];
  needsSetup?: boolean;
  canDiagnose?: boolean;
  updateAvailable?: boolean;
  installed: boolean;
  reopenRequired?: boolean;
  submitting?: boolean;
  operation?: ReviewedAttempt["operation"];
  attempt?: ReviewedAttempt;
  disabledReason?: string;
  canUndo: boolean;
  phase: "idle" | "waiting" | "preparing" | "building" | "installed" | "failed" | "cancelled";
  failure?: ReviewedFailure;
  error?: string;
  // Set on an app's undoable mods when its last change could not be undone.
  undoError?: string;
};
export function isPending(item: ReviewedMod) {
  return (
    !!item.submitting ||
    item.phase === "waiting" ||
    item.phase === "preparing" ||
    item.phase === "building"
  );
}

export type ReviewedMods = {
  items: readonly ReviewedMod[];
  busy: boolean;
  loading?: boolean;
  error?: string;
  canRetry: boolean;
  install(ids: readonly string[]): Promise<void>;
  update(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  undo(appId: string): Promise<void>;
  refresh(): Promise<void>;
  cancel(id?: string): Promise<void>;
  retry(id?: string): Promise<void>;
};

import { useEffect, useSyncExternalStore } from "react";
import { msg, useMessages } from "gt-react";
import { m as message } from "~/i18n/messages";
import { didReloadT3, noteModChanges, useLibrary } from "./library";
import { reviewedEditorIdea } from "./reviewedEditorIdea";
import { hasSource, source } from "./sourceClient";
import { attachModJobChat } from "./modJobChat";
import { modJobGateway, resumeModJobs } from "./modJobGateway";
import { MOD_JOB_FAILURE_TEXT, modJobStore, type ModJob } from "./modJobs";
import { classifyErrorCategory, trackDesktopEvent } from "../../lib/analytics";

export type ReviewedStatus = Pick<
  ReviewedMods,
  "items" | "busy" | "canRetry" | "error" | "loading"
> & {
  t3Current?: boolean;
  hostRecovery?: boolean;
  hostUpdates?: boolean;
  snapshot?: ReviewedSnapshot;
};
// Only older hosts need recovery from renderer history. A new host owns all retry decisions.
const interrupted = new Set<string>();
for (const job of modJobStore.list().toReversed()) {
  if (job.kind !== "install") continue;
  for (const item of job.items) {
    if (
      !job.superseded &&
      (job.status === "running" || job.status === "failed") &&
      item.phase !== "installed" &&
      item.phase !== "cancelled"
    )
      interrupted.add(item.id);
    else interrupted.delete(item.id);
  }
}
function recover(status: ReviewedStatus): ReviewedStatus {
  if (status.hostRecovery) interrupted.clear();
  if (!interrupted.size) return status;
  let canRetry = status.canRetry;
  const items = status.items.map((item): ReviewedMod => {
    if (!interrupted.has(item.id)) return item;
    if (item.installed || item.phase !== "idle" || item.canAdapt) {
      interrupted.delete(item.id);
      return item;
    }
    // A preview blocks the card until Keep or Discard refreshes the catalog.
    if (item.disabledReason) return item;
    canRetry = true;
    return {
      ...item,
      phase: "failed",
      operation: "install",
      error: message(MOD_JOB_FAILURE_TEXT.unknown),
    };
  });
  return { ...status, items, canRetry };
}
const subscribers = new Set<() => void>();
let state: ReviewedStatus = { loading: true, items: [], busy: false, canRetry: false };
let sequence = 0;
let mutationSequence = 0;
let appliedMutation = 0;
let snapshotRequest = 0;
type Contact =
  | { phase: "live"; snapshot: ReviewedStatus }
  | { phase: "retrying"; last: ReviewedStatus; count: number }
  | { phase: "unavailable"; last: ReviewedStatus };
let contact: Contact = { phase: "retrying", last: state, count: 0 };
let submitting = 0;

function lostContact(error: unknown) {
  const last = contact.phase === "live" ? contact.snapshot : contact.last;
  const count = contact.phase === "live" ? 1 : contact.phase === "retrying" ? contact.count + 1 : 5;
  contact = count < 5 ? { phase: "retrying", last, count } : { phase: "unavailable", last };
  update({ ...state, busy: state.busy || last.busy, loading: false, error: String(error) });
  clearTimeout(timer);
  if (state.busy || idleWaiters.size || subscribers.size)
    timer = setTimeout(() => void refresh(), Math.min(600 * 2 ** (count - 1), 4800));
}

let timer: ReturnType<typeof setTimeout> | undefined;
function update(next: ReviewedStatus) {
  state = next;
  for (const notify of subscribers) notify();
}
function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    if (!state.items.length && state.error) {
      const { error: _previous, ...clean } = state;
      state = { ...clean, loading: true };
    }
    void refresh();
    resumeModJobs();
    window.addEventListener("launcher-source-updated", refresh);
    window.addEventListener("launcher-mods-changed", refresh);
  }
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) {
      if (!state.busy && !idleWaiters.size) clearTimeout(timer);
      window.removeEventListener("launcher-source-updated", refresh);
      window.removeEventListener("launcher-mods-changed", refresh);
    }
  };
}
const trackedFinishedJobs = new Set<string>();

function trackFinishedModJobs(before: readonly ModJob[], after: readonly ModJob[]) {
  const wasRunning = new Set(before.filter((job) => job.status === "running").map((job) => job.id));
  for (const job of after) {
    if (job.status === "running" || !wasRunning.has(job.id) || trackedFinishedJobs.has(job.id)) {
      continue;
    }
    trackedFinishedJobs.add(job.id);
    const durationMs = Math.max(0, job.updatedAt - job.createdAt);
    for (const item of job.items) {
      const outcome =
        item.phase === "installed"
          ? "succeeded"
          : item.phase === "failed" || item.phase === "cancelled"
            ? item.phase
            : job.status;
      trackDesktopEvent("desktop.mod.install_finished", {
        modId: item.id,
        appId: item.appId,
        modKind: "reviewed",
        jobKind: job.kind,
        modCount: job.items.length,
        outcome,
        ...(item.failure ? { errorCategory: item.failure } : {}),
        durationMs,
      });
    }
  }
}

async function request(
  action: ReviewedCommand,
  ids: readonly string[] = [],
  queuedJob?: { id: string; retry: boolean; agent?: boolean },
  onAccepted?: (status: ReviewedStatus) => void,
) {
  if (!hasSource) return;
  if (
    (action === "reviewedInstall" || action === "reviewedRetry" || action === "reviewedUpdate") &&
    ids.length &&
    ids.every((id) => state.items.some((item) => item.id === id && item.submitting))
  )
    return;
  const isMutation = action !== "reviewedList";
  const token = ++sequence;
  const mutationToken = isMutation ? ++mutationSequence : mutationSequence;
  clearTimeout(timer);
  const wasBusy = state.busy;
  const previousItems = state.items;
  const previousSnapshot = state.snapshot;
  if (action === "reviewedList" && !state.items.length && !state.loading)
    update({ ...state, loading: true });
  // Keep the original job and chat even if the catalog changed while Get was queued.
  const job = queuedJob
    ? modJobStore.get(queuedJob.id)
    : action === "reviewedRetry" &&
        !previousItems.some((item) => item.operation === "update" && ids.includes(item.id))
      ? modJobStore.resume(ids)
      : undefined;
  if (job) {
    // A retry reuses the failed job ID, but its new attempt has its own outcome.
    const retry = action === "reviewedRetry" || queuedJob?.retry;
    if (retry) trackedFinishedJobs.delete(job.id);
    if (!queuedJob) void attachModJobChat(modJobStore, job.id, modJobGateway);
    for (const item of job.items) {
      trackDesktopEvent("desktop.mod.install_started", {
        modId: item.id,
        appId: item.appId,
        modKind: "reviewed",
        jobKind: job.kind,
        modCount: job.items.length,
        action: retry ? "retry" : "install",
      });
    }
  } else if (
    action === "reviewedRemove" ||
    action === "reviewedUndo" ||
    action === "reviewedCancel"
  ) {
    const targetId = ids[0];
    const matched = targetId
      ? previousItems.find((item) => item.id === targetId || item.appId === targetId)
      : undefined;
    trackDesktopEvent("desktop.mod.action", {
      ...(matched
        ? { modId: matched.id, appId: matched.appId }
        : targetId
          ? { modId: targetId }
          : {}),
      modKind: "reviewed",
      action:
        action === "reviewedRemove" ? "remove" : action === "reviewedUndo" ? "undo" : "cancel",
    });
  }
  const restart = action === "reviewedRetry" && ids.length === 1 && interrupted.has(ids[0]!);
  if (action !== "reviewedList") {
    submitting++;
    const items =
      action === "reviewedInstall" || action === "reviewedRetry" || action === "reviewedUpdate"
        ? previousItems.map((item) =>
            ids.includes(item.id) ? { ...item, submitting: true } : item,
          )
        : action === "reviewedUndo"
          ? previousItems.map((item) => {
              if (item.appId !== ids[0]) return item;
              const { undoError: _previous, ...retried } = item;
              return retried;
            })
          : previousItems;
    update({ ...state, items, busy: true });
  }
  try {
    const cancelling =
      action === "reviewedCancel" && ids.length === 1
        ? previousItems.find((item) => item.id === ids[0])?.attempt
        : undefined;
    const reply = await source({
      action: restart ? "reviewedInstall" : action,
      ...(queuedJob?.agent && { authorized: true }),
      ids,
      ...(cancelling?.phase === "pending" && { attemptId: cancelling.id }),
    });
    let { reviewedStatus } = reply;
    if (reviewedStatus) onAccepted?.(reviewedStatus);
    if (action === "reviewedCancel" && reviewedStatus && ids[0])
      observeGetCancel(ids[0], reviewedStatus);
    if (action === "reviewedInstall" && !reviewedStatus) {
      // An empty acknowledgement cannot identify a host attempt.
      for (const id of ids) rejectGetSubmission(id, "The install status could not be verified.");
    }
    if (action === "reviewedInstall") {
      // A Cancel clicked while this request was still on its way found nothing to cancel on the
      // host. Now that the host has the Get, cancel it there.
      const cancelled = ids.filter((id) =>
        markGetSubmitted(id, reviewedStatus?.items.find((item) => item.id === id)?.attempt?.id),
      );
      if (cancelled.length) {
        // An acknowledgement can arrive after another window has already retried this Get.
        const attemptId = reviewedStatus?.items.find((item) => item.id === cancelled[0])?.attempt
          ?.id;
        const cancellation = await source({
          action: "reviewedCancel",
          ids: cancelled,
          ...(attemptId && { attemptId }),
        }).catch(() => undefined);
        if (cancellation?.reviewedStatus) {
          reviewedStatus = cancellation.reviewedStatus;
          observeGetCancel(cancelled[0]!, reviewedStatus);
        }
      }
    }
    // IPC arrival order and request order can both differ from the order Electron sampled.
    // A new launcher starts at one. A reply from before that restart cannot switch us back.
    const order = reviewedStatus?.snapshot;
    if (order) {
      const current = state.snapshot;
      if (
        current &&
        (order.sessionId === current.sessionId
          ? order.sequence <= current.sequence
          : token < snapshotRequest)
      ) {
        // The newer snapshot may have arrived before Get was acknowledged.
        if (action === "reviewedInstall" && contact.phase === "live") observeGets(contact.snapshot);
        if (state.busy || contact.phase !== "live") {
          clearTimeout(timer);
          timer = setTimeout(() => void refresh(), 600);
        }
        return;
      }
      snapshotRequest = Math.max(token, snapshotRequest);
    } else if (isMutation ? mutationToken < appliedMutation : token !== sequence) {
      if (isMutation && reviewedStatus) {
        modJobStore.observe({ ...observeGets(recover(reviewedStatus)), interrupted });
        if (!timer) timer = setTimeout(() => void refresh(), 600);
      }
      return;
    }
    if (isMutation) appliedMutation = Math.max(appliedMutation, mutationToken);
    if (!reviewedStatus) {
      if (state.snapshot && state.snapshot !== previousSnapshot) return;
      if (!isMutation) {
        if (contact.phase !== "live" && !state.busy && !idleWaiters.size) {
          update({ ...state, items: previousItems, busy: wasBusy, loading: false });
          return;
        }
        return lostContact("The install status could not be verified.");
      }
      update({ ...state, items: previousItems });
      void refresh();
      return;
    }
    // T3 can activate each saved edition before the rest of the queue settles.
    if (reviewedStatus.t3Current) didReloadT3();
    if (state.busy) {
      const previous = new Map(state.items.map((item) => [item.id, item]));
      const prior = (item: ReviewedMod) => previous.get(item.attempt?.requestedId ?? item.id);
      const updated = (before: ReviewedMod | undefined, item: ReviewedMod) =>
        !!before?.installed && item.installed && !!before.updateAvailable && !item.updateAvailable;
      noteModChanges(
        reviewedStatus.items
          .filter((item) => {
            const before = prior(item);
            // An update keeps the mod installed but replaces its code, so the open app is stale too.
            return (
              !(reviewedStatus.t3Current && item.appId === "t3") &&
              !!before &&
              (before.installed !== item.installed || updated(before, item))
            );
          })
          .map((item) => ({
            appId: item.appId,
            id: item.id,
            update: updated(prior(item), item),
          })),
      );
    }
    const next = recover(reviewedStatus);
    contact = { phase: "live", snapshot: next };
    update(next);
    const jobsBefore = modJobStore.list();
    modJobStore.observe({ ...observeGets(next), interrupted });
    trackFinishedModJobs(jobsBefore, modJobStore.list());
    if (reviewedStatus.busy) timer = setTimeout(() => void refresh(), 600);
    else if (wasBusy || action !== "reviewedList") {
      window.dispatchEvent(new Event("launcher-mods-changed"));
    }
  } catch (error) {
    if (action === "reviewedInstall" || queuedJob) {
      const reason = error instanceof Error ? error.message : String(error);
      for (const id of ids) rejectGetSubmission(id, reason);
    }
    const stale = isMutation ? mutationToken < appliedMutation : token !== sequence;
    if (stale) return;
    if (action === "reviewedList") return lostContact(error);
    // The Get queue settles rejected submissions as cancelled or failed with a classified reason.
    // Its completion handler reports that outcome once the job matches the card.
    if (job && !queuedJob) {
      const jobsBefore = modJobStore.list();
      modJobStore.patch(job.id, (j) => ({ ...j, status: "failed", failure: "unknown" }));
      trackFinishedModJobs(jobsBefore, modJobStore.list());
    } else if (!queuedJob) {
      trackDesktopEvent("desktop.mod.action", {
        ...(ids[0] ? { modId: ids[0] } : {}),
        modKind: "reviewed",
        action,
        outcome: "failed",
        errorCategory: classifyErrorCategory(error),
      });
    }
    // A rejected IPC has no host sequence. Preserve changes from any newer catalog
    // and only mark the requested row if its attempt is still the same.
    const advanced = state.snapshot && state.snapshot !== previousSnapshot;
    const rows = advanced ? state.items : previousItems;
    const unchanged = (item: ReviewedMod) => {
      if (!advanced) return true;
      const before = previousItems.find((row) => row.id === item.id);
      return before?.installed === item.installed && before.attempt?.id === item.attempt?.id;
    };
    const failure = String(error);
    const operation = {
      reviewedInstall: "install",
      reviewedRetry: "install",
      reviewedUpdate: "update",
      reviewedRemove: "remove",
      reviewedUndo: "undo",
    } as const;
    const failedOperation = operation[action as keyof typeof operation];
    update({
      ...state,
      items:
        action === "reviewedUndo"
          ? // Undo names an app, not a mod. The mods stay installed and Undo stays available.
            rows.map((item) =>
              item.appId === ids[0] && item.canUndo && unchanged(item)
                ? { ...item, undoError: message(msg("Could not undo the last change. Try again.")) }
                : item,
            )
          : !failedOperation
            ? rows
            : rows.map((item) =>
                ids.includes(item.id) && unchanged(item)
                  ? { ...item, phase: "failed", operation: failedOperation, error: failure }
                  : item,
              ),
      loading: false,
      busy: advanced ? state.busy : wasBusy,
    });
    if (!advanced) {
      contact = {
        phase: "retrying",
        last: contact.phase === "live" ? contact.snapshot : contact.last,
        count: 1,
      };
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 600);
    }
  } finally {
    if (isMutation) submitting--;
    if (!submitting && contact.phase === "live" && !state.busy) {
      for (const resolve of idleWaiters) resolve();
      idleWaiters.clear();
    }
  }
}
const refresh = () => request("reviewedList");
const idleWaiters = new Set<() => void>();
function whenIdle() {
  if (!submitting && contact.phase === "live" && !state.busy) return Promise.resolve();
  if (!submitting && contact.phase !== "live" && !state.busy) {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), 600);
  }
  return new Promise<void>((resolve) => idleWaiters.add(resolve));
}
function failedUpdate(item: ReviewedMod) {
  return (
    item.installed &&
    item.updateAvailable &&
    !item.submitting &&
    !item.disabledReason &&
    item.phase === "failed" &&
    item.operation === "update" &&
    item.attempt?.operation === "update" &&
    item.attempt.requestedId === item.id &&
    item.attempt.phase === "failed" &&
    (item.failure?.kind === "conflict" || item.failure?.kind === "unknown")
  );
}

async function updateMod(
  host: ReturnType<typeof useAdaptationHost>,
  id: string,
  router: ReturnType<typeof useRouter>,
) {
  const selected = state.items.find((row) => row.id === id);
  if (!selected?.installed || !selected.updateAvailable) return;
  const matches = (row: ReviewedMod) => row.id === id && row.appId === selected.appId;
  if (state.hostUpdates) {
    // The host can admit a new app while another builds, and orders same-app successors.
    if (isPending(selected) || selected.disabledReason) return;
    await request("reviewedUpdate", [id], undefined, (status) => {
      const attempt = status.items.find(matches)?.attempt;
      if (
        status.hostUpdates &&
        attempt?.operation === "update" &&
        attempt.requestedId === id &&
        attempt.id !== selected.attempt?.id &&
        (attempt.phase === "pending" || attempt.phase === "failed")
      ) {
        updateReceipts.set(id, { appId: selected.appId, attemptId: attempt.id, handled: false });
      }
    });
    return explainUpdates(host, router);
  }
  return enqueueUpdate(
    id,
    whenIdle,
    async (accept) => {
      const before = state.items.find(matches);
      if (!before?.installed || !before.updateAvailable || before.submitting) return;
      await request("reviewedUpdate", [id], undefined, (status) => {
        const attempt = status.items.find(matches)?.attempt;
        if (
          attempt?.operation === "update" &&
          attempt.requestedId === id &&
          attempt.id !== before.attempt?.id
        )
          accept(attempt.id);
      });
    },
    async (accepted) => {
      const failed = () =>
        state.items.find(
          (row) => matches(row) && row.attempt?.id === accepted && failedUpdate(row),
        );
      const previous = failed();
      if (!previous) return;

      // Only the host can verify that the original revision and replacement still match.
      await refresh();
      const row = failed();
      if (!row?.canDiagnose || row === previous || state.error || state.hostUpdates) return;
      await explainUpdate(host, row, false);
    },
  );
}

function updateJob(row: ReviewedMod, jobs: readonly ModJob[]) {
  return jobs.find(
    (job) =>
      job.kind === "update" &&
      job.status === "failed" &&
      job.items.some(
        (item) =>
          item.id === row.id && item.appId === row.appId && item.attemptId === row.attempt?.id,
      ),
  );
}

// A legacy renderer could send a plan without recording a claim. Only the renderer
// that received a fresh Update acknowledgement may request an automatic explanation.
const updateReceipts = new Map<string, { appId: string; attemptId: string; handled: boolean }>();
async function explainUpdates(
  host: ReturnType<typeof useAdaptationHost>,
  router: ReturnType<typeof useRouter>,
) {
  if (
    !state.hostUpdates ||
    state.error ||
    !host.localId ||
    !host.local.ready ||
    !host.config ||
    readPrimaryEnvironmentId() !== host.localId
  )
    return;
  const pending: Promise<unknown>[] = [];
  for (const row of state.items) {
    if (!failedUpdate(row) || !row.canDiagnose || row.diagnosisThread || !row.attempt?.id) continue;
    const receipt = updateReceipts.get(row.id);
    if (receipt?.appId === row.appId && receipt.attemptId === row.attempt.id) {
      if (receipt.handled) continue;
      receipt.handled = true;
      pending.push(explainUpdate(host, row, true, router));
    } else {
      // Without a receipt, expose the existing Ask agent for help action in an
      // empty job chat. Never infer permission to send from missing local history.
      const job = modJobStore.recordFailedUpdate(row) ?? updateJob(row, modJobStore.list());
      if (job && !job.thread && !job.asked && job.chat === "on-demand") {
        pending.push(attachModJobChat(modJobStore, job.id, modJobGateway, "get"));
      }
    }
  }
  await Promise.all(pending);
}

async function explainUpdate(
  host: ReturnType<typeof useAdaptationHost>,
  row: ReviewedMod,
  durable: boolean,
  router?: ReturnType<typeof useRouter>,
) {
  const attemptId = row.attempt?.id;
  if (!attemptId) return;
  const job =
    modJobStore.recordFailedUpdate(row) ?? (durable && updateJob(row, modJobStore.list()));
  if (!job || job.asked) return;
  const controller = new AbortController();
  let claiming: ScopedThreadRef | undefined;
  const guard = () => {
    const latest = state.items.find(
      (item) => item.id === row.id && item.appId === row.appId && item.attempt?.id === attemptId,
    );
    // A catalog refresh can publish our own claim before its IPC reply arrives.
    const owner = latest?.diagnosisThread;
    const eligible = owner
      ? claiming?.environmentId === owner.environmentId && claiming.threadId === owner.threadId
      : latest?.canDiagnose;
    if (
      state.error ||
      !!state.hostUpdates !== durable ||
      !latest ||
      !failedUpdate(latest) ||
      !eligible
    )
      controller.abort();
  };
  const claim = async (thread: ScopedThreadRef) => {
    claiming = thread;
    try {
      const reply = await source({
        action: "reviewedClaimDiagnosis",
        ids: [row.id],
        attemptId,
        diagnosisThread: thread,
      });
      if (reply.claimed === true) return true;
    } catch {
      // A lost acknowledgement may still have saved a chat on the host.
    }
    if (!controller.signal.aborted) await refresh();
    return false;
  };
  if (router && durable && row.canAdapt && row.failure?.kind === "conflict") {
    return enqueueGet({
      item: row,
      catalog: state.items,
      host,
      router,
      update: { job, claim },
      latest: () => state.items.find((item) => item.id === row.id),
      refresh,
    });
  }
  const unsubscribe = subscribe(guard);
  try {
    await diagnoseReviewedGet(
      host,
      row,
      state.items,
      job.id,
      controller.signal,
      (thread) => {
        modJobStore.patch(job.id, (j) => ({ ...j, thread, asked: true, chat: "ready" }));
      },
      undefined,
      durable ? claim : undefined,
    );
  } catch {
    // Keep the original failure and any attached chat available for manual help.
  } finally {
    unsubscribe();
  }
}

// A successful IPC reply can be only a queue acknowledgement. Observe this
// mod until its host operation settles, even if the original card unmounts.
async function removeReviewed(id: string, fromChat = false) {
  const selected = state.items.find((item) => item.id === id);
  if (!selected?.installed || isPending(selected)) return false;
  const { appId } = selected;
  const read = () => state.items.find((item) => item.id === id && item.appId === appId);
  let attempt = selected.attempt?.id;
  async function remove(signal?: AbortSignal): Promise<RemovalStatus> {
    if (signal) await refresh();
    const current = read();
    if (
      signal?.aborted ||
      !current ||
      (signal && current.phase === "cancelled") ||
      current.disabledReason
    )
      return "declined";
    if (signal && (contact.phase !== "live" || state.error)) return "unavailable";
    if (!current.installed) return "ok";
    if (isPending(current) || current.attempt?.id !== attempt) return "busy";
    await request("reviewedRemove", [id], undefined, (reply) => {
      attempt = reply.items.find((item) => item.id === id)?.attempt?.id;
    });
    const pending = () => {
      const row = read();
      return contact.phase === "live" && row && isPending(row) && row.attempt?.id === attempt;
    };
    if (pending()) {
      const settled = Promise.withResolvers<void>();
      const observe = () => {
        if (!pending()) settled.resolve();
      };
      const off = subscribe(observe);
      try {
        await settled.promise;
      } finally {
        off();
      }
    }
    const row = read();
    if (row?.phase === "cancelled") return "declined";
    if (!row || contact.phase !== "live" || state.error || row.installed || isPending(row))
      return "failed";
    return "ok";
  }
  const result = fromChat ? await remove() : await removeWithRecovery({ appId, modId: id }, remove);
  if (result !== "ok") return false;
  forgetModGet(appId, id);
  return true;
}

const actions = {
  remove: async (id: string) => {
    await removeReviewed(id);
  },
  undo: (id: string) => request("reviewedUndo", [id]),
};

type GetContext = {
  readonly appId?: string | undefined;
  readonly background?: boolean;
  readonly router: ReturnType<typeof useRouter>;
  readonly host: ReturnType<typeof useAdaptationHost>;
};

// Get buttons and agent tools share one queue, so stacking, conflicts and retries behave the same.
async function installMods(
  ids: readonly string[],
  items: readonly ReviewedMod[],
  { appId, router, host, background }: GetContext,
  retry = false,
) {
  await Promise.all(
    [...new Set(ids)].map(async (id) => {
      const item = items.find((row) => row.id === id);
      if (!item || item.installed || (item.disabledReason && !item.canAdapt)) return;
      let attempt: ModJob | undefined;
      await enqueueGet({
        item,
        catalog: items,
        appId,
        ...(background
          ? { background }
          : { cancelNative: () => void request("reviewedCancel", [id]) }),
        router,
        host,
        latest: () => state.items.find((row) => row.id === id),
        install: (selected, jobId) => {
          if (!hasSource || state.items.some((row) => row.id === selected && row.submitting)) {
            rejectGetSubmission(selected, "The install status could not be verified.");
            return Promise.resolve();
          }
          attempt = modJobStore.get(jobId);
          return request("reviewedInstall", [selected], {
            id: jobId,
            retry,
            agent: true,
          });
        },
        refresh,
      });
      // The queue can settle after the last host reply (including a
      // conflict that continued in chat). Use the same once-per-attempt
      // accounting as the host observer, only for the job we started.
      if (attempt) trackFinishedModJobs([attempt], modJobStore.list());
    }),
  );
}

function withStoreCopy(item: ReviewedMod, m: typeof message) {
  const idea = reviewedEditorIdea(item.appId, item.id);
  return idea
    ? { ...item, name: m(idea.name), description: m(idea.patchSummary) ?? item.description }
    : item;
}

/** The installer for agent tools: a fresh catalog, and the same Get queue and Remove as the Store. */
export const reviewedModsForAgent = {
  async read(): Promise<ReviewedStatus> {
    if (!subscribers.size || contact.phase !== "live") await refresh();
    const queue = getQueueSnapshot();
    return {
      ...state,
      items: state.items.map((item) => withStoreCopy(getRow(item, queue), message)),
    };
  },
  /** Queues the Gets and returns at once; installs finish in the background like a Store Get. */
  install(ids: readonly string[], context: Omit<GetContext, "appId">) {
    void installMods(ids, state.items, { ...context, background: true });
  },
  async remove(id: string) {
    if (!(await removeReviewed(id, true))) throw new Error("Mod removal could not be verified.");
  },
};
const skip = () => () => {};
export function useReviewedMods(enabled = true, appId?: string): ReviewedMods {
  const router = useRouter();
  const { tabs } = useLibrary();
  const host = useAdaptationHost(null);
  const queue = useSyncExternalStore(subscribeToGets, getQueueSnapshot);
  const current = useSyncExternalStore(enabled ? subscribe : skip, () => state);
  const hasFailedUpdate = enabled && current.items.some(failedUpdate);
  const jobs = useSyncExternalStore(
    hasFailedUpdate ? modJobStore.subscribe : skip,
    modJobStore.list,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reconcile desktop diagnosis claims after a restart or a polled Update failure.
  useEffect(() => {
    if (hasFailedUpdate && current.hostUpdates) void explainUpdates(host, router);
  }, [current, hasFailedUpdate, host, router]);

  const m = useMessages();
  const items = (enabled ? current.items : []).map((row) => {
    const saved = getRow(row, queue);
    const stale =
      saved.installed &&
      tabs?.some(
        (tab) =>
          (tab.app.id === saved.appId || (saved.appId === "photocraft" && tab.photo)) &&
          tab.pendingMods?.has(saved.id),
      );
    const thread = failedUpdate(saved) && (saved.diagnosisThread ?? updateJob(saved, jobs)?.thread);
    const item =
      stale || thread
        ? {
            ...saved,
            ...(thread && { adaptationChat: thread as ScopedThreadRef }),
            ...(stale && { reopenRequired: true }),
          }
        : saved;
    return withStoreCopy(item, m);
  });
  const install = (ids: readonly string[], retry = false) =>
    installMods(ids, items, { appId, router, host }, retry);
  return {
    ...actions,
    ...current,
    canRetry:
      current.canRetry ||
      items.some(
        (item) => queue.has(item.id) && (item.phase === "failed" || item.phase === "cancelled"),
      ),
    items,
    install,
    cancel: async (id?: string) => {
      if (
        id &&
        queue.has(id) &&
        queue.get(id)?.controller !== getQueueSnapshot().get(id)?.controller
      )
        return;
      if (id && (cancelUpdate(id) || cancelGet(id))) return;
      if (id && current.hostUpdates) {
        const shown = current.items.find((row) => row.id === id);
        if (shown?.operation === "update") {
          const live = state.items.find((row) => row.id === id);
          if (
            shown.attempt?.phase !== "pending" ||
            live?.attempt?.id !== shown.attempt.id ||
            live.attempt.phase !== "pending"
          )
            return;
        }
      }
      await request("reviewedCancel", id ? [id] : []);
    },
    refresh: async () => {
      await refresh();
      if (enabled) await explainUpdates(host, router);
    },
    update: (id: string) => updateMod(host, id, router),
    retry: (id?: string) => {
      const row = id && state.items.find((item) => item.id === id);
      if (row && row.operation === "update" && row.installed) {
        // Older hosts retain the replacement behind their own Retry command.
        return row.attempt?.operation === "update"
          ? updateMod(host, row.id, router)
          : request("reviewedRetry", [row.id]);
      }
      if (row && !row.installed && (!row.operation || row.operation === "install"))
        return install([row.id], true);
      return id && hasGet(id) ? install([id], true) : request("reviewedRetry", id ? [id] : []);
    },
  };
}
