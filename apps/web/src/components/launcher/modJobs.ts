import * as Schema from "effect/Schema";
import type { ReviewedAttempt, ReviewedFailure } from "@t3tools/contracts/reviewedMods";
import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { reviewedEditorIdea } from "./reviewedEditorIdea";
import { hasPendingModInstall } from "./savedInstalls";
import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { m, type MessageResolver } from "~/i18n/messages";

/**
 * A chat job survives retries. Each accepted change has its own Electron attempt ID.
 * Older hosts expose only catalog state. The failure kind maps to a fixed sentence; `detail` keeps a short
 * installer error for the agent prompt only, never the Updates list.
 */
export type ModJobKind = "install" | "update" | "t3-update";
export type ModJobStatus = "running" | "succeeded" | "failed" | "cancelled";
export type ModJobPhase =
  | "waiting"
  | "preparing"
  | "building"
  | "installed"
  | "failed"
  | "cancelled";
export type ModJobFailureKind = ReviewedFailure["kind"];
/** Which tool step stopped and how. Closed values only, never installer text. */
export type ModJobFailureEvidence = Pick<ReviewedFailure, "stage" | "cause">;
export function failureEvidence(failure: ReviewedFailure | undefined) {
  const { stage, cause } = failure ?? {};
  return stage || cause ? { ...(stage && { stage }), ...(cause && { cause }) } : undefined;
}
export type ModJobChatState = "pending" | "ready" | "unavailable" | "on-demand";

export type HostAttempt =
  | { phase: "submitting"; jobId: string }
  | { phase: "accepted" | "cancel-requested"; attemptId: string | undefined }
  | {
      phase: "finished";
      attemptId: string | undefined;
      result: "installed" | "failed" | "cancelled";
    };

const repairErrors = {
  "needs-account": "Connect AI to continue.",
  "model-changed": "The connected model changed. Try again.",
  paused: "The chat is paused. Resume it in the chat, then try again.",
  busy: "The chat is still busy.",
  stopped: "The requested edit did not finish.",
  empty: "No source changes found.",
  unapplied: "The mod was not applied.",
} as const;
type RepairFailure = keyof typeof repairErrors;
export type RepairState =
  | { phase: "needs-account" | "repairing" | "applying" | "installed" }
  | { phase: "failed"; kind: Exclude<RepairFailure, "needs-account"> };

const repairKinds = Object.keys(repairErrors) as RepairFailure[];
export class RepairError extends Schema.TaggedError<
  RepairError,
  { readonly brand: unique symbol }
>()("RepairError", {
  kind: Schema.Literals(repairKinds),
}) {
  override get message() {
    return repairErrors[this.kind];
  }
}

export const isRepairError = Schema.is(RepairError);

export function repairFailure(error: unknown): RepairError {
  if (isRepairError(error)) return error;
  if (error instanceof Error) {
    if (error.message === "The connected model changed. Choose the account again.")
      return new RepairError({ kind: "needs-account" });
    const kind = repairKinds.find((key) => repairErrors[key] === error.message);
    if (kind) return new RepairError({ kind });
  }
  return new RepairError({ kind: "stopped" });
}

export type ModJobItem = {
  id: string;
  appId: string;
  name: string;
  phase: ModJobPhase;
  savedForReopen?: boolean;
  attemptId?: string | undefined;
  previousAttemptId?: string | undefined;
  failure?: ModJobFailureKind | undefined;
  /** Belongs to this item's own failure; a retry or a later success clears it with the failure. */
  failureEvidence?: ModJobFailureEvidence | undefined;
  detail?: string | undefined;
};
export type ModJobThread = { environmentId: string; threadId: string };
export type ModJob = {
  id: string;
  kind: ModJobKind;
  status: ModJobStatus;
  repair?: RepairState | undefined;
  items: ModJobItem[];
  /** A later catalog or uninstall confirmed this result is no longer current. */
  superseded?: boolean;
  failure?: ModJobFailureKind | undefined;
  /** Short installer error for the agent prompt. */
  detail?: string | undefined;
  /** Silent conversation for this job; created without a model turn or a route change. */
  chat: ModJobChatState;
  thread?: ModJobThread;
  installChat?: boolean;
  /** Set once the user asked the agent; the thread has a model turn from then on. */
  asked: boolean;
  /** Only an installer-dispatched turn owns a repair workspace. Ask and app drafts do not. */
  repairMessageId?: string | undefined;
  repairRequestId?: string | undefined;
  createdAt: number;
  /** When the latest Retry began. A retry reuses the job, which may be days old. */
  attemptStartedAt?: number;
  updatedAt: number;
};

/** The slice of the installer's status this module reads. */
export type InstallerItem = {
  id: string;
  appId: string;
  name: string;
  installed: boolean;
  reopenRequired?: boolean;
  attempt?: ReviewedAttempt;
  phase: "idle" | ModJobPhase;
  error?: string;
  failure?: ReviewedFailure;
};
export type InstallerStatus = {
  items: readonly InstallerItem[];
  busy: boolean;
  interrupted?: ReadonlySet<string>;
};

const KEEP = 20;
const STORAGE_KEY = "agent-native.modJobs.v1";

export const MOD_JOB_FAILURE_TEXT: Record<ModJobFailureKind, string> = {
  "app-update-required": msg("Update the app before installing mods."),
  "mailcraft-running": msg("Quit MailCraft first so it can save your work."),
  "blocked-preview": msg("Save or discard your unsaved edits in Custom mods first."),
  "operation-unavailable": msg("This change can no longer be undone."),
  "stale-revision": msg(
    "This mod changed since you opened Apps & Mods. Reopen Apps & Mods and try again.",
  ),
  "deletion-prevented": msg("This update would delete a file. Your current version was kept."),
  "no-change": msg("No changes found."),
  conflict: msg(
    "This mod overlaps another one you installed. Retry to have an agent combine them.",
  ),
  "unclear-place": msg(
    "It’s unclear which lines the mod added and which are yours, so nothing was changed. If another mod changes these lines, remove that mod first and try again. Otherwise, undo your edits around them or ask for help in chat.",
  ),
  irreversible: msg("This change could not be made safely reversible, so it was not installed."),
  "draft-changed": msg("Your edits changed while this installed. Nothing was overwritten."),
  "unsaved-edits": msg(
    "Your unsaved changes are in the way. Save or discard them, then try again.",
  ),
  "edits-conflict": msg("Your unsaved changes overlap with this update, so nothing was changed."),
  "disk-space": msg(
    "Local storage is unavailable or full. Try again after freeing space or allowing storage.",
  ),
  network: msg("Check your connection and try again."),
  unknown: msg("Couldn’t verify the installation. Try again."),
};

const repairMessages: Record<RepairFailure, string> = {
  "needs-account": msg("Connect AI to continue."),
  "model-changed": msg("The connected model changed. Try again."),
  paused: msg("The chat is paused. Resume it in the chat, then try again."),
  busy: msg("The chat is still busy. Retry when it finishes."),
  stopped: msg("The agent stopped. Continue in chat or retry."),
  empty: msg("The agent made no changes. Continue in chat or retry."),
  unapplied: msg("Couldn’t apply the changes. Try again."),
};

const chatFailureMessages: Partial<Record<ModJobFailureKind, string>> = {
  conflict: msg("This conflicts with another change"),
  "unsaved-edits": msg("Your unsaved changes are in the way. Save or discard them."),
  "disk-space": msg("Local storage is unavailable or full."),
  network: msg("Check your connection."),
  unknown: msg("Couldn’t finish installing."),
};

const chatRepairMessages: Partial<Record<RepairFailure, string>> = {
  "model-changed": msg("The connected model changed."),
  paused: msg("The chat is paused. Resume it in chat."),
  busy: msg("The chat is still busy."),
  stopped: msg("The agent stopped before finishing."),
  empty: msg("The agent made no changes."),
  unapplied: msg("Couldn’t apply the changes."),
};

/** Match known outcomes only. A host or provider diagnostic can contain private data. */
export function modFailureMessage(
  kind: ModJobFailureKind | undefined,
  detail?: string,
  options?: { hasChat?: boolean },
) {
  const hasChat = options?.hasChat === true;
  if (kind && kind !== "unknown") {
    return (hasChat && chatFailureMessages[kind]) || MOD_JOB_FAILURE_TEXT[kind];
  }
  const repair = repairKinds.find((key) => repairErrors[key] === detail);
  if (repair) return (hasChat && chatRepairMessages[repair]) || repairMessages[repair];
  switch (detail) {
    case "The install stopped before any changes were applied.":
      return msg("The install stopped before any changes were applied.");
    case "This needs Apple’s developer tools.":
      return msg("This needs Apple’s developer tools. Try again to install them.");
    case "Build failed":
      return msg("Build failed");
    case "Free space and retry.":
      return hasChat ? msg("Local storage is unavailable or full.") : msg("Free space and retry.");
    default: {
      const classified = classifyFailure(detail);
      return (hasChat && chatFailureMessages[classified]) || MOD_JOB_FAILURE_TEXT[classified];
    }
  }
}

/** One short line of the installer's error, for the agent only. */
export function errorDetail(error: string | undefined): string | undefined {
  const text = (error ?? "").replace(/\s+/g, " ").trim().slice(0, 600);
  return text || undefined;
}

/** Compatibility for older hosts and operations without a typed result. */
export function classifyFailure(error: string | undefined): ModJobFailureKind {
  const text = (error ?? "").toLowerCase();
  if (
    text.includes("conflicts with the other changes") ||
    text.includes("conflicts with other changes you have installed") ||
    text.includes("overlaps your saved changes")
  )
    return "conflict";
  if (text.includes("cannot be safely reversed")) return "irreversible";
  if (text.includes("draft changed during installation")) return "draft-changed";
  if (text.includes("unsaved") && text.includes("conflict with this update"))
    return "edits-conflict";
  if (text.includes("unsaved") && text.includes("changed during the update"))
    return "draft-changed";
  if (/discard or keep .* staged changes/.test(text)) return "unsaved-edits";
  if (/not enough free space|free at least .*space|free space/.test(text)) return "disk-space";
  if (/download|fetch failed|network|check your connection/.test(text)) return "network";
  return "unknown";
}

function requestKey(kind: ModJobKind, ids: readonly string[]): string {
  return `${kind}:${[...new Set(ids)].toSorted().join(",")}`;
}
function keyOf(job: Pick<ModJob, "kind" | "items">) {
  return requestKey(
    job.kind,
    job.items.map((item) => item.id),
  );
}

function mintId(now: number, random: () => number) {
  return `modjob-${now.toString(36)}-${Math.floor(random() * 36 ** 5)
    .toString(36)
    .padStart(5, "0")}`;
}

function displayName(item: Pick<InstallerItem, "appId" | "id" | "name">) {
  const idea = reviewedEditorIdea(item.appId, item.id);
  return idea ? m(idea.name) : item.name;
}

function newJob(
  kind: ModJobKind,
  ids: readonly string[],
  items: readonly InstallerItem[],
  now = Date.now(),
  random = Math.random,
): ModJob {
  const requested = [...new Set(ids)].flatMap((id) => items.find((item) => item.id === id) ?? []);
  return {
    id: mintId(now, random),
    kind,
    status: "running",
    items: requested.map((item) => ({
      id: item.id,
      appId: item.appId,
      name: displayName(item),
      phase: "waiting",
    })),
    chat: "pending",
    asked: false,
    createdAt: now,
    updatedAt: now,
  };
}

/** Folds the installer's status into a job; returns the same object when nothing changed. */
export function observe(job: ModJob, status: InstallerStatus, now = Date.now()): ModJob {
  if (job.status !== "running") return job;
  // The host still reports the original conflict while the chat owns its copy.
  if (
    (job.repair?.phase === "repairing" || job.repair?.phase === "applying") &&
    !job.items.some((item) =>
      status.items.some(
        (row) =>
          row.id === item.id &&
          ((row.installed && (job.kind !== "update" || row.phase === "installed")) ||
            (item.attemptId && row.attempt && row.attempt.id !== item.attemptId)),
      ),
    )
  )
    return job;
  let waitingForRetry = false;
  const items = job.items.map((previous): ModJobItem => {
    const live = status.items.find(
      (candidate) =>
        candidate.id === previous.id ||
        (candidate.attempt?.requestedId === previous.id &&
          candidate.attempt.operation === "update"),
    );
    if (!live) return previous;
    const attempt = live.attempt;
    // The old host result can still be visible in another window while the
    // retry is waiting for its own acknowledgement.
    if (
      attempt &&
      attempt.id === previous.previousAttemptId &&
      attempt.id !== previous.attemptId &&
      !live.installed
    ) {
      waitingForRetry = true;
      return previous;
    }
    if (attempt && previous.attemptId && previous.attemptId !== attempt.id)
      return { ...previous, phase: "cancelled" };
    const item = attempt ? { ...previous, attemptId: attempt.id, id: live.id } : previous;
    if (live.installed && live.reopenRequired && live.phase === "installed")
      return { ...item, phase: "installed", savedForReopen: true };
    if (live.phase === "failed" || (live.phase === "idle" && status.interrupted?.has(item.id))) {
      return {
        ...item,
        phase: "failed",
        failure: live.failure?.kind ?? classifyFailure(live.error),
        failureEvidence: failureEvidence(live.failure),
        detail: errorDetail(live.error),
      };
    }
    if (live.phase === "idle") {
      return live.installed ? { ...item, phase: "installed" } : item;
    }
    return {
      ...item,
      phase: live.phase,
      failure: undefined,
      failureEvidence: undefined,
      detail: undefined,
    };
  });
  const failed = items.find((item) => item.phase === "failed");
  // Busy covers every app. Only this job's results matter. A cancelled build can
  // still finish committing while the installer unwinds, so wait for idle then.
  const settled =
    !waitingForRetry &&
    (!status.busy || items.every(({ phase }) => phase === "installed" || phase === "failed"));
  const status_: ModJobStatus = !settled
    ? "running"
    : failed
      ? "failed"
      : items.every((item) => item.phase === "installed")
        ? "succeeded"
        : "cancelled";
  const changed = status_ !== job.status || items.some((item, index) => item !== job.items[index]);
  return changed
    ? {
        ...job,
        items,
        status: status_,
        repair:
          status_ === "running"
            ? job.repair
            : status_ === "succeeded" && job.repair
              ? { phase: "installed" }
              : undefined,
        failure: failed?.failure,
        detail: failed?.detail,
        updatedAt: now,
      }
    : job;
}

/** What the user can read in Updates: no model text, only fixed sentences and mod names. */
export function jobSummary(job: ModJob, resolve: MessageResolver = m): string {
  const names = job.items.map((item) => item.name).join(", ");
  const repair = job.repair;
  const reason = resolve(
    repair?.phase === "needs-account"
      ? repairMessages["needs-account"]
      : repair?.phase === "failed"
        ? repairMessages[repair.kind]
        : modFailureMessage(job.failure, job.detail),
  );
  if (job.kind === "t3-update") {
    if (job.status === "succeeded")
      return resolve(msg`Updated ${{ appName: T3_APP_NAME }} and replayed your mods`);
    if (job.status === "cancelled")
      return resolve(msg`Cancelled the ${{ appName: T3_APP_NAME }} update`);
    if (job.status === "failed")
      return resolve(msg`Updating ${{ appName: T3_APP_NAME }} failed. ${{ reason }}`);
    return resolve(msg`Updating ${{ appName: T3_APP_NAME }} and replaying your mods`);
  }
  const update = job.kind === "update";
  if (job.status === "succeeded") {
    if (job.items.some((item) => item.savedForReopen))
      return resolve(msg("Saved version")) + " · " + names;
    return update ? resolve(msg`Updated ${{ names }}`) : resolve(msg`Installed ${{ names }}`);
  }
  if (job.status === "cancelled") return resolve(msg`Cancelled ${{ names }}`);
  if (job.status === "failed") {
    return update
      ? resolve(msg`Updating ${{ names }} failed. ${{ reason }}`)
      : resolve(msg`Installing ${{ names }} failed. ${{ reason }}`);
  }
  return update ? resolve(msg`Updating ${{ names }}`) : resolve(msg`Installing ${{ names }}`);
}

/** Threads can outlive the local activity list. Never persist a transient status as their title. */
export function modJobTitle(job: ModJob): string {
  const names =
    job.kind === "t3-update" ? T3_APP_NAME : job.items.map((item) => item.name).join(", ");
  return (m(msg("Mods")) + " · " + names).slice(0, 80);
}

export function jobPrompt(job: ModJob): string {
  return JSON.stringify({
    job: job.id,
    status: job.status,
    summary: jobSummary(job),
    ...(job.detail ? { error: job.detail } : {}),
    items: job.items.map(({ id, appId, phase }) => ({ id, appId, phase })),
  });
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem"> &
  Partial<Pick<globalThis.Storage, "key" | "length" | "removeItem">>;
const PHASES = ["waiting", "preparing", "building", "installed", "failed", "cancelled"];
const STATUSES = ["running", "succeeded", "failed", "cancelled"];
const isText = (value: unknown): value is string => typeof value === "string";

function parseJob(value: unknown): ModJob | null {
  if (!value || typeof value !== "object") return null;
  const job = value as Partial<ModJob>;
  if (
    !isText(job.id) ||
    !(job.kind === "install" || job.kind === "update" || job.kind === "t3-update") ||
    !STATUSES.includes(job.status as string) ||
    !Array.isArray(job.items) ||
    typeof job.createdAt !== "number"
  ) {
    return null;
  }
  const items = job.items.filter(
    (item): item is ModJobItem =>
      !!item &&
      isText(item.id) &&
      isText(item.appId) &&
      isText(item.name) &&
      (item.attemptId === undefined || isText(item.attemptId)) &&
      (item.previousAttemptId === undefined || isText(item.previousAttemptId)) &&
      PHASES.includes(item.phase),
  );
  if (!items.length && job.kind !== "t3-update") return null;
  const thread =
    job.thread && isText(job.thread.environmentId) && isText(job.thread.threadId)
      ? { environmentId: job.thread.environmentId, threadId: job.thread.threadId }
      : undefined;
  const repair = job.repair;
  const validRepair =
    repair?.phase === "repairing" ||
    repair?.phase === "applying" ||
    repair?.phase === "needs-account" ||
    repair?.phase === "installed" ||
    (repair?.phase === "failed" && repairKinds.includes(repair.kind));
  return {
    id: job.id,
    repair: validRepair
      ? repair
      : job.detail === repairErrors["needs-account"]
        ? { phase: "needs-account" }
        : undefined,
    kind: job.kind,
    status: job.status as ModJobStatus,
    ...(job.status !== "running" && job.superseded === true && { superseded: true }),
    items,
    ...(job.failure ? { failure: job.failure } : {}),
    ...(isText(job.detail) ? { detail: errorDetail(job.detail) } : {}),
    chat: thread
      ? "ready"
      : job.chat === "unavailable" || job.chat === "on-demand"
        ? job.chat
        : "pending",
    ...(thread ? { thread } : {}),
    ...(job.installChat === true && { installChat: true }),
    asked: job.asked === true,
    ...(thread &&
      job.asked === true &&
      isText(job.repairMessageId) &&
      job.repairMessageId.trim() &&
      isText(job.repairRequestId) &&
      job.repairRequestId.trim() && {
        repairMessageId: job.repairMessageId,
        repairRequestId: job.repairRequestId,
      }),
    createdAt: job.createdAt,
    ...(typeof job.attemptStartedAt === "number" && { attemptStartedAt: job.attemptStartedAt }),
    updatedAt: typeof job.updatedAt === "number" ? job.updatedAt : job.createdAt,
  };
}

export function createModJobStore(
  storage: Storage | undefined = typeof localStorage === "undefined" ? undefined : localStorage,
) {
  const listeners = new Set<() => void>();
  let selectedId: string | undefined;
  const activeKey = STORAGE_KEY + ".active.";
  function read(key: string) {
    try {
      const raw = storage?.getItem(key);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.flatMap((entry) => parseJob(entry) ?? []) : [];
    } catch {
      return [];
    }
  }
  const recent = (all: readonly ModJob[]) => {
    const live = all.filter((job) => job.status === "running");
    const history = all
      .filter((job) => job.status !== "running")
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, KEEP);
    return [...live, ...history].sort((a, b) => b.createdAt - a.createdAt);
  };
  const restored = new Map(read(STORAGE_KEY).map((job) => [job.id, job]));
  if (storage?.key) {
    for (let i = 0; i < (storage.length ?? 0); i++) {
      const key = storage.key(i);
      if (key?.startsWith(activeKey)) {
        for (const job of read(key)) restored.set(job.id, job);
      }
    }
  }
  let jobs = recent([...restored.values()]);
  const unsaved = new Set<string>();
  // Installs left running by an earlier session, until Get is pressed for them again.
  const carried = new Set(
    jobs.filter((job) => job.status === "running" && job.kind === "install").map((job) => job.id),
  );
  // A queued mod the installer never received is not cancelled while its saved Get can still
  // continue. Cancelling it here would make that Get start a second job.
  const awaitingResume = (job: ModJob, status: InstallerStatus) =>
    carried.has(job.id) &&
    job.items.some(
      (item) =>
        !item.attemptId &&
        !status.items.some((row) => row.id === item.id && (row.installed || row.attempt)) &&
        hasPendingModInstall(item.appId, item.id, Date.now()),
    );
  const set = (changed: ModJob) => {
    jobs = recent([changed, ...jobs.filter((job) => job.id !== changed.id)]);
    try {
      // Separate keys keep concurrent windows from overwriting each other's live jobs.
      if (storage?.key && changed.status === "running") {
        storage.setItem(activeKey + changed.id, JSON.stringify([changed]));
      } else if (storage) {
        const history = recent([
          changed,
          ...read(STORAGE_KEY).filter((job) => job.id !== changed.id),
        ]);
        storage.setItem(STORAGE_KEY, JSON.stringify(history));
        storage.removeItem?.(activeKey + changed.id);
      }
      unsaved.delete(changed.id);
    } catch {
      // A failed write leaves the in-memory version ahead of storage.
      unsaved.add(changed.id);
    }
    for (const listener of listeners) listener();
  };
  const patch = (id: string, change: (job: ModJob) => ModJob) => {
    const current = jobs.find((job) => job.id === id);
    if (!current) return;
    // A second window can still have the pre-chat job in memory after the
    // owner has bound its thread or moved the result from active to history.
    const latest = unsaved.has(id)
      ? current
      : ((storage?.key ? read(activeKey + id)[0] : undefined) ??
        read(STORAGE_KEY).find((job) => job.id === id) ??
        current);
    const next = change(latest);
    if (next !== latest) set(next);
    else if (latest !== current && JSON.stringify(latest) !== JSON.stringify(current)) {
      jobs = jobs.map((job) => (job.id === id ? latest : job));
      for (const listener of listeners) listener();
    }
  };
  return {
    list: () => jobs,
    // Multiple queued operations can share an app chat. Show the one the user opened.
    select(id: string) {
      selectedId = id;
      for (const listener of listeners) listener();
    },
    forThread(environmentId: string, threadId: string) {
      const matches = (job: ModJob) =>
        job.thread?.environmentId === environmentId && job.thread.threadId === threadId;
      // Newest first is useful for history, but the oldest waiting install
      // starts first. Prefer an actual build over its queued siblings.
      const running = (job: ModJob) => matches(job) && job.status === "running";
      const current =
        jobs.find((job) => job.id === selectedId && !job.superseded && matches(job)) ??
        jobs.findLast(
          (job) =>
            running(job) &&
            job.items.some((row) => row.phase === "preparing" || row.phase === "building"),
        ) ??
        jobs.findLast(running) ??
        jobs.find(matches);
      // Rolling back the latest Get must not resurrect an older chat banner.
      return current?.superseded ? undefined : current;
    },
    latestInstall({ id, appId }: Pick<ModJobItem, "id" | "appId">) {
      return jobs.find(
        (job) =>
          job.kind === "install" &&
          job.items.some((item) => item.id === id && item.appId === appId),
      );
    },
    get: (id: string) => jobs.find((job) => job.id === id),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Get installs the selected mods even if the app already has other mods. */
    begin(ids: readonly string[], items: readonly InstallerItem[]): ModJob | undefined {
      const job = newJob("install", ids, items);
      if (!job.items.length) return undefined;
      const running = jobs.find(
        (other) => other.status === "running" && keyOf(other) === keyOf(job),
      );
      if (running) {
        carried.delete(running.id);
        return running;
      }
      set(job);
      return job;
    },
    /** Record an already failed Update without reporting a second install or starting another task. */
    recordFailedUpdate(row: InstallerItem) {
      const attempt = row.attempt;
      if (
        !attempt ||
        jobs.some(
          (job) => job.kind === "update" && job.items.some((item) => item.attemptId === attempt.id),
        )
      )
        return;
      const { error: _error, ...safe } = row;
      const result = observe(newJob("update", [row.id], [safe]), { items: [safe], busy: false });
      if (result.status !== "failed") return;
      const job = { ...result, chat: "on-demand" as const };
      set(job);
      return job;
    },
    /** Retry only the selected items and keep the original job and chat. */
    resume(ids: readonly string[], jobId?: string): ModJob | undefined {
      const retryable = (item: ModJobItem) => item.phase === "failed" || item.phase === "cancelled";
      const previous = jobs.find(
        (job) =>
          !job.superseded &&
          (!jobId || job.id === jobId) &&
          job.kind === "install" &&
          (ids.length
            ? ids.every((id) => job.items.some((item) => item.id === id && retryable(item)))
            : job.status === "failed"),
      );
      if (!previous) return undefined;
      let resumed: ModJob | undefined;
      const now = Date.now();
      patch(previous.id, (job) => {
        if (
          job.superseded ||
          job.status !== previous.status ||
          job.updatedAt !== previous.updatedAt ||
          job.items.some((item, index) => item.attemptId !== previous.items[index]?.attemptId)
        )
          return job;
        resumed = {
          ...job,
          status: "running",
          repair: undefined,
          detail: undefined,
          failure: undefined,
          items: job.items.map((item) =>
            retryable(item) && (ids.length ? ids.includes(item.id) : item.phase === "failed")
              ? {
                  ...item,
                  name: displayName(item),
                  phase: "waiting",
                  failure: undefined,
                  failureEvidence: undefined,
                  previousAttemptId: item.attemptId,
                  attemptId: undefined,
                }
              : item,
          ),
          attemptStartedAt: now,
          updatedAt: now,
        };
        return resumed;
      });
      return resumed;
    },
    observe(status: InstallerStatus) {
      const activated = (item: ModJobItem) =>
        item.savedForReopen &&
        item.attemptId &&
        status.items.some(
          (row) =>
            row.id === item.id &&
            row.attempt?.id === item.attemptId &&
            row.attempt?.phase === "activated",
        );
      for (const job of jobs) {
        if (job.status === "running" && job.kind !== "t3-update") {
          if (awaitingResume(job, status)) continue;
          patch(job.id, (j) => observe(j, status));
        } else if (job.status === "succeeded" && !job.superseded && job.items.some(activated)) {
          patch(job.id, (j) => ({
            ...j,
            items: j.items.map((item) =>
              activated(item) ? { ...item, savedForReopen: false } : item,
            ),
          }));
        } else if (
          !status.busy &&
          job.status === "succeeded" &&
          !job.superseded &&
          job.items.some((item) =>
            status.items.some(
              (row) =>
                row.appId === item.appId &&
                row.id === item.id &&
                row.phase === "idle" &&
                row.installed === false,
            ),
          )
        ) {
          // Preserve the original outcome in the job history, including its chat binding.
          patch(job.id, (j) => ({ ...j, superseded: true }));
        }
      }
    },
    /** A source version replay (Update with mods); there are no mod items, only the outcome. */
    beginT3Update(): ModJob {
      const running = jobs.find((job) => job.kind === "t3-update" && job.status === "running");
      if (running) return running;
      const job = newJob("t3-update", [], []);
      set(job);
      return job;
    },
    /**
     * Settles the newest running T3 update. The replay restarts the app, so call this on open
     * too. A failure message is classified and dropped, never stored.
     */
    finishT3Update(outcome: "succeeded" | "failed" | "cancelled", error?: string) {
      const running = jobs.find((job) => job.kind === "t3-update" && job.status === "running");
      if (!running) return undefined;
      patch(running.id, (job) => ({
        ...job,
        status: outcome,
        failure: outcome === "failed" ? classifyFailure(error) : undefined,
        updatedAt: Date.now(),
      }));
      return jobs.find((job) => job.id === running.id);
    },
    patch,
  };
}
export type ModJobStore = ReturnType<typeof createModJobStore>;

export const modJobStore = createModJobStore();

export function useModJobForThread(environmentId: string, threadId: string) {
  return useSyncExternalStore(modJobStore.subscribe, () =>
    modJobStore.forThread(environmentId, threadId),
  );
}

export function useModChatTitle(environmentId: string, threadId: string, title: string) {
  const job = useModJobForThread(environmentId, threadId);
  if (!job) return title;
  // Older installs saved the running summary. Leave user-renamed conversations alone.
  const legacy = jobSummary({ ...job, status: "running" }).slice(0, 80);
  return title === modJobTitle(job) || title === legacy ? jobSummary(job).slice(0, 80) : title;
}
