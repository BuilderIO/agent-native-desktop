import type { PhoneCommit } from "./PhoneRequests.ts";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Compare installer bytes with the pinned desktop catalog digest.
import * as NodeCrypto from "node:crypto";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { trackLocalModWork } from "./LocalModActivity.ts";
import type {
  ReviewedAttempt,
  ReviewedCommand,
  ReviewedFailure,
  ReviewedSnapshot,
} from "@t3tools/contracts";
import {
  type createReviewedJobStore,
  type ReviewedDiagnosisThread,
  type ReviewedJobs,
  updateRevision,
} from "./ReviewedJobStore.ts";
import { reviewedBlock, ReviewedError, reviewedFailure } from "./ReviewedFailure.ts";
import {
  isReviewedConflict,
  ReviewedDraftChanged,
  type ReviewedChange,
} from "./ReviewedTransaction.ts";

const isDraftChanged = Schema.is(ReviewedDraftChanged);

type Operation = ReviewedChange["operation"];
export type ReviewedItem = ReviewedChange["patches"][number] & {
  appId: string;
  installed: boolean;
  canUndo: boolean;
  description: string;
  disabledReason?: string;
  setupGB?: number;
  drift?: boolean;
  // The Store offers a newer version, which cannot go on top of this one.
  removeToUpdate?: boolean;
  // Not part of this app. Every Get must confirm that the Store still offers it.
  live?: true;
  // Removed and no longer offered. Only Undo can use it, from the card with this ID.
  undoCard?: string;
};
export function reviewedPatchDigest(row: ReviewedItem) {
  // Before the first download the listing already pins the patch in its ID.
  return row.live && !row.patch
    ? row.id.slice(row.appId.length + 1)
    : NodeCrypto.hash("sha256", row.patch);
}

type Task = {
  phone?: PhoneCommit;
  attemptId: string;
  operation: Operation;
  phase: "waiting" | "preparing" | "building" | "cancelled" | "failed";
  error?: string;
  failure?: ReviewedFailure;
  replacementId?: string;
  update?: NonNullable<ReviewedJobs[number]["update"]>;
  conflicts?: string[];
  group?: symbol;
  agent?: boolean;
  needsSetup?: boolean;
  diagnosis?: "pending" | "ready" | ReviewedDiagnosisThread;
};
type Batch = {
  controller: AbortController;
  ids: string[];
  operation: Operation;
  applying?: boolean;
  publishing?: boolean;
};

function matchesUpdate(
  row: ReviewedItem,
  update: NonNullable<Task["update"]>,
  replacementId: string | undefined,
) {
  return (
    row.appId === update.appId &&
    row.installed &&
    row.replacement !== undefined &&
    row.replacement.id === replacementId &&
    updateRevision(row.patch, row.replacement.patch) === update.revision
  );
}

/** Only the user can fix this one, and its own text says how. */
const needsUser = (error: unknown): error is Error & { name: "EditorPrerequisiteError" } =>
  error instanceof Error && error.name === "EditorPrerequisiteError";

function canExplain(error: unknown, allowSetup = false) {
  if (!(error instanceof Error)) return false;
  for (let depth = 0; depth < 5 && error instanceof Error; depth++) {
    if (
      ("code" in error && (!allowSetup || error.code !== "ENOENT")) ||
      error.name === "AbortError" ||
      needsUser(error) ||
      /permission|not allowed|denied|cancel|abort|network|disk|free space|memory|EACCES|EPERM|ENOSPC/i.test(
        error.message,
      ) ||
      (!allowSetup &&
        /timeout|timed out|toolchain|dependenc|module|ENOENT|not found/i.test(error.message))
    )
      return false;
    error = error.cause;
  }
  return true;
}

export function createReviewedInstaller(driver: {
  jobs?: ReturnType<typeof createReviewedJobStore>;
  catalog(appId?: string): Promise<ReviewedItem[]>;
  prepare(
    appId: string,
    signal: AbortSignal,
    operation: Operation,
    phone?: PhoneCommit,
  ): Promise<void>;
  /** Confirms that a live mod is still offered, and fetches its patch unless it is on this Mac. */
  download?(item: ReviewedItem, signal: AbortSignal): Promise<string>;
  apply(appId: string, change: ReviewedChange, phone?: PhoneCommit): Promise<void>;
  freeBytes(): Promise<number>;
}) {
  const sessionId = SecureRandom.uuidV4Unsafe();
  let sequence = 0;
  const committed = new Map<
    string,
    { attempt: ReviewedAttempt; installed: boolean; patch: string }
  >();
  const tasks = new Map<string, Task>();
  const removing = new Set<string>();
  const running = new Map<string, Batch>();
  const idleWaiters = new Map<string, Array<() => void>>();
  function settleIdle(appId: string) {
    if (running.has(appId) && !closed) return;
    for (const resolve of idleWaiters.get(appId) ?? []) resolve();
    idleWaiters.delete(appId);
  }
  let items: ReviewedItem[] = [];
  let refreshing: Promise<void> | undefined;
  let closed = false;
  const pending = (task: Task) => task.phase !== "cancelled" && task.phase !== "failed";
  const busy = () => running.size > 0 || [...tasks.values()].some(pending);
  const untrack = trackLocalModWork(busy);
  const find = (id: string) => items.find((item) => item.id === id);
  const undoOnly = (row: ReviewedItem) => !!row.undoCard && !row.installed;
  // The removed version whose Undo another card carries, such as the new version's.
  const carried = (id: string) =>
    items.find((row) => undoOnly(row) && row.undoCard === id && row.id !== id);
  const hidden = (row: ReviewedItem) =>
    undoOnly(row) && row.undoCard !== row.id && !!find(row.undoCard!);
  // Retry and Cancel on that card mean its Undo, unless the card has work of its own.
  function taskId(id: string) {
    const row = tasks.has(id) ? undefined : carried(id);
    return row && tasks.has(row.id) ? row.id : id;
  }
  // A failed install whose patch reached the saved edition anyway (for example through a
  // concurrent agent save) is installed. Keeping the failure would leave a dead Retry.
  const settled = (operation: Operation, row: ReviewedItem | undefined) =>
    (operation === "install" || operation === "remove") &&
    row?.installed === (operation === "install");
  let restored = false;
  // Only an explicit retry can resume a matching install or update. A later Remove or
  // Undo can refer to entirely different work, so never persist those operations.
  function save() {
    if (closed || !driver.jobs || !restored) return;
    const rows: ReviewedJobs[number][] = [];
    for (const [id, task] of tasks) {
      if (
        task.phone ||
        task.phase === "cancelled" ||
        (task.operation !== "install" && task.operation !== "update")
      )
        continue;
      rows.push({
        id,
        attemptId: task.attemptId,
        phase: task.phase,
        ...(task.replacementId && { replacementId: task.replacementId }),
        ...(task.update && { update: task.update }),
        ...(task.update &&
          task.diagnosis && {
            diagnosis: task.diagnosis === "ready" ? ("pending" as const) : task.diagnosis,
          }),
        ...(task.failure && { failure: task.failure }),
      });
    }
    return driver.jobs.save(rows);
  }
  function refresh() {
    if (refreshing) return refreshing;
    // During other builds, reconcile only finished apps awaiting diagnosis. Never
    // replace another app's in-flight progress with a stale checkout snapshot.
    const pendingApps = new Set<string>();
    if (busy()) {
      for (const [id, task] of tasks) {
        const app = find(id)?.appId;
        if (app && !running.has(app) && task.diagnosis === "pending") pendingApps.add(app);
      }
      if (!pendingApps.size) return;
    }
    const catalog = pendingApps.size
      ? Promise.all(
          [...pendingApps].map(async (app) =>
            (await driver.catalog(app)).filter((row) => row.appId === app),
          ),
        ).then((rows) =>
          [...items.filter((row) => !pendingApps.has(row.appId)), ...rows.flat()].sort((a, b) =>
            a.id.localeCompare(b.id),
          ),
        )
      : driver.catalog();
    refreshing = catalog
      .then(async (rows) => {
        items = rows;
        for (const [id, receipt] of committed) {
          const row = find(id);
          if (
            !row ||
            row.installed !== receipt.installed ||
            row.patch !== receipt.patch ||
            row.drift
          )
            committed.delete(id);
        }
        if (!restored && driver.jobs) {
          for (const saved of await driver.jobs.read()) {
            const row = find(saved.id);
            if (!row || row.drift || row.installed !== !!saved.replacementId) continue;
            if (saved.replacementId && row.replacement?.id !== saved.replacementId) continue;
            if (saved.update && !matchesUpdate(row, saved.update, saved.replacementId)) continue;
            tasks.set(saved.id, {
              attemptId: saved.attemptId ?? SecureRandom.uuidV4Unsafe(),
              operation: saved.replacementId ? "update" : "install",
              ...(saved.replacementId && { replacementId: saved.replacementId }),
              ...(saved.update && { update: saved.update }),
              ...(saved.update &&
                saved.attemptId &&
                saved.phase === "failed" &&
                saved.diagnosis &&
                // An older version could leave a conflict waiting for an agent. Only keep its chat.
                (saved.failure?.kind === "unknown" ||
                  (saved.failure?.kind === "conflict" && saved.diagnosis !== "pending")) && {
                  diagnosis: saved.diagnosis,
                }),
              phase: "failed",
              failure: saved.failure ?? { kind: "unknown" },
            });
          }
          restored = true;
        }
        for (const [id, task] of tasks) {
          const row = find(id);
          if (
            !row ||
            (task.operation === "update" && row.replacement?.id !== task.replacementId) ||
            (task.update && !matchesUpdate(row, task.update, task.replacementId)) ||
            (task.phase === "failed" && settled(task.operation, row))
          )
            tasks.delete(id);
          else if (
            task.diagnosis === "pending" &&
            (!pendingApps.size || pendingApps.has(row.appId))
          )
            task.diagnosis = "ready";
        }
        await save();
      })
      .finally(() => {
        refreshing = undefined;
      });
    return refreshing;
  }
  function currentUpdate(id: string, task: Task, rows: readonly ReviewedItem[]) {
    if (!task.update) return false;
    const row = rows.find((item) => item.id === id);
    return (
      !!row &&
      !row.disabledReason &&
      !row.drift &&
      matchesUpdate(row, task.update, task.replacementId)
    );
  }

  async function claimDiagnosis(id: string, attemptId: string, thread: ReviewedDiagnosisThread) {
    const task = tasks.get(id);
    if (
      closed ||
      !driver.jobs ||
      !task?.update ||
      task.attemptId !== attemptId ||
      task.phase !== "failed" ||
      task.diagnosis !== "ready" ||
      running.has(task.update.appId)
    )
      return false;
    if (!currentUpdate(id, task, await driver.catalog(task.update.appId))) return false;
    if (closed || tasks.get(id) !== task || running.has(task.update.appId)) return false;

    // Claim before dispatch. A lost reply or renderer restart must reconnect to the
    // original chat, never start another turn. Ordinary progress saves are best effort,
    // so require a durable receipt before granting the claim.
    const claimed = { ...task, diagnosis: thread };
    tasks.set(id, claimed);
    await save();
    const saved = (await driver.jobs.read()).find(
      (row) => row.id === id && row.attemptId === attemptId,
    );
    return (
      !closed &&
      tasks.get(id) === claimed &&
      saved?.phase === "failed" &&
      saved.update?.appId === task.update.appId &&
      saved.update.revision === task.update.revision &&
      saved.replacementId === task.replacementId &&
      typeof saved.diagnosis === "object" &&
      saved.diagnosis.environmentId === thread.environmentId &&
      saved.diagnosis.threadId === thread.threadId
    );
  }

  function conflicts(item: Pick<ReviewedItem, "id" | "disabledReason" | "drift">) {
    const task = tasks.get(item.id);
    if (item.disabledReason && !item.drift) return;
    if (
      task?.operation === "install" &&
      task.phase === "failed" &&
      (task.failure?.kind === "conflict" || (task.agent && task.conflicts))
    )
      return task.conflicts ?? [item.id];
    return !task && item.drift ? [item.id] : undefined;
  }
  function status() {
    return {
      reviewedStatus: {
        hostUpdates: true,
        snapshot: { sessionId, sequence: ++sequence } satisfies ReviewedSnapshot,
        ...(driver.jobs && { hostRecovery: true }),
        busy: busy(),
        canRetry: [...tasks.values()].some((t) => !pending(t)),
        items: items
          .filter((row) => !hidden(row))
          .map((row) => {
            const { patch: _patch, live: _live, undoCard: _card, replacement, ...item } = row;
            const task = tasks.get(taskId(item.id));
            const attempt: ReviewedAttempt | undefined = task
              ? {
                  id: task.attemptId,
                  requestedId: item.id,
                  operation: task.operation,
                  phase:
                    task.phase === "failed" || task.phase === "cancelled" ? task.phase : "pending",
                }
              : committed.get(item.id)?.attempt;
            const canAdapt =
              (!item.installed && task?.operation !== "undo" && !!conflicts(item)) ||
              (item.appId !== "t3" &&
                item.installed &&
                replacement?.id === item.id &&
                task?.operation === "update" &&
                task.phase === "failed" &&
                task.failure?.kind === "conflict");
            const batch = running.get(item.appId);
            // An applying driver can still report a commit after its signal is aborted.
            // Once this card is out of apply, unrelated work need not delay its retry.
            const finalCancellation =
              task?.phase === "cancelled" &&
              task.operation === "install" &&
              !item.installed &&
              !(batch?.applying && batch.ids.includes(item.id));
            return {
              ...item,
              ...(carried(item.id)?.canUndo && { canUndo: true, undoReplaced: true as const }),
              ...(undoOnly(row) && { undoOnly: true as const }),
              ...(attempt && { attempt }),
              ...(finalCancellation && { finalCancellation: true as const }),
              ...(item.installed && replacement ? { updateAvailable: true } : {}),
              ...(task ? { operation: task.operation } : {}),
              canAdapt,
              ...(task?.agent && task.conflicts && { selection: task.conflicts }),
              ...(task?.needsSetup && { needsSetup: true }),
              ...(typeof task?.diagnosis === "object" && { diagnosisThread: task.diagnosis }),
              canDiagnose:
                task?.diagnosis === "ready" &&
                !item.disabledReason &&
                !item.drift &&
                (task.operation === "install"
                  ? !item.installed
                  : item.installed && !!replacement && replacement.id === task.replacementId),
              canBatch:
                !item.installed &&
                !undoOnly(row) &&
                !item.disabledReason &&
                !item.drift &&
                !canAdapt &&
                (!task || task.operation === "install"),
              phase: task?.phase ?? (item.installed ? "installed" : "idle"),
              ...(task?.failure ? { failure: task.failure } : {}),
              ...(task?.error ? { error: task.error } : {}),
            };
          }),
      },
    };
  }

  // running owns one writer per app. Only two prepared apps may compile at once.
  let compiling = 0;
  const waiting = new Set<() => void>();
  async function acquireCompiler(signal: AbortSignal) {
    signal.throwIfAborted();
    if (compiling < 2) {
      compiling++;
      return;
    }
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const cancel = () => {
      if (waiting.delete(resolve)) reject(signal.reason);
    };
    waiting.add(resolve);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await promise;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }
  function releaseCompiler() {
    const next = waiting.values().next().value;
    if (next) {
      waiting.delete(next);
      next();
    } else compiling--;
  }
  // A live mod starts its own batch, so a failed check or download stays its own.
  function joins(id: string, appId: string) {
    const row = find(id);
    return row?.appId === appId && !row.live;
  }
  let reserved = 0;
  async function run(appId: string, batch: Batch) {
    const { controller, operation } = batch;
    const agent = tasks.get(batch.ids[0]!)?.agent;
    // Managed commands enforce their own liveness deadlines. A cold build can
    // spend minutes installing dependencies or waiting for the compiler.
    const phone = tasks.get(batch.ids[0]!)?.phone;
    const signal = phone ? AbortSignal.any([controller.signal, phone.signal]) : controller.signal;
    const charge = (find(batch.ids[0]!)?.setupGB ?? 1) * 1_000_000_000;
    reserved += charge;
    try {
      if ((await driver.freeBytes()) < reserved)
        throw new ReviewedError(
          "disk-space",
          "Not enough free space. Free space and retry this install.",
        );
      signal.throwIfAborted();
      const first = find(batch.ids[0]!);
      // A copy from an earlier Get does not prove that the mod is still offered.
      if (operation === "install" && first?.live && driver.download) {
        const patch = await driver.download(first, signal);
        signal.throwIfAborted();
        first.patch = patch;
      }
      await driver.prepare(appId, signal, operation, ...(phone ? [phone] : []));
      // Capture identities before applying. A late publication can outlive a cancel or retry.
      const publishing = new Map<string, string>();
      await acquireCompiler(signal);
      try {
        signal.throwIfAborted();
        if ((await driver.freeBytes()) < 512_000_000)
          throw new ReviewedError(
            "disk-space",
            "Not enough free space to build. Free space and retry.",
          );
        signal.throwIfAborted();
        if (operation === "install") {
          const group = tasks.get(batch.ids[0]!)?.group;
          for (const [id, task] of tasks) {
            if (
              task.group === group &&
              task.agent === agent &&
              task.phase === "waiting" &&
              task.operation === operation &&
              joins(id, appId)
            )
              batch.ids.push(id);
          }
        }
        batch.ids.sort();
        const patches = batch.ids.map((id) => {
          const task = tasks.get(id)!;
          publishing.set(id, task.attemptId);
          tasks.set(id, { ...task, phase: "building" });
          return { ...find(id)! };
        });
        if (driver.jobs) await save();
        signal.throwIfAborted();
        // Preparation and the compiler queue can both outlive the revision that
        // was clicked. Read only this app and never substitute a newer target.
        let installed: string[] | undefined;
        if (operation === "update" || operation === "remove") {
          const id = batch.ids[0]!;
          const task = tasks.get(id)!;
          const rows = await driver.catalog(appId);
          signal.throwIfAborted();
          if (operation === "update" && !currentUpdate(id, task, rows))
            throw reviewedBlock("stale-revision");
          installed = rows
            .filter((row) => row.appId === appId && row.installed && !batch.ids.includes(row.id))
            .map((row) => row.patch);
        }
        if (
          phone &&
          (patches.length !== 1 ||
            patches[0]!.id !== phone.mod?.id ||
            NodeCrypto.hash("sha256", patches[0]!.patch) !== phone.mod.patchDigest)
        )
          throw reviewedBlock("stale-revision");
        batch.applying = true;
        await driver.apply(
          appId,
          {
            operation,
            patches,
            ...(installed && { installed }),
            signal,
            beforePublish: () => {
              signal.throwIfAborted();
              batch.publishing = true;
            },
          },
          ...(phone ? [phone] : []),
        );
      } finally {
        releaseCompiler();
      }
      for (const id of batch.ids) tasks.delete(id);
      // Keep progress readable while other apps build without querying their locked workspaces.
      for (const row of items) {
        if (row.appId !== appId) continue;
        row.canUndo = operation !== "undo" && batch.ids.includes(row.id);
        // A new saved change supersedes retries for this app's previous Undo group.
        if (!row.canUndo && tasks.get(row.id)?.operation === "undo") tasks.delete(row.id);
        if (batch.ids.includes(row.id)) {
          const requestedId = row.id;
          if (operation === "update" && row.replacement) {
            row.id = row.replacement.id;
            row.patch = row.replacement.patch;
            delete row.replacement;
          } else {
            row.installed = operation === "undo" ? !row.installed : operation === "install";
          }
          committed.set(row.id, {
            attempt: {
              id: publishing.get(requestedId)!,
              requestedId,
              operation,
              phase: "committed",
            },
            installed: row.installed,
            patch: row.patch,
          });
        }
        delete row.setupGB;
      }
    } catch (error) {
      // Only an explicit Get with a connected provider can hand off its exact selection.
      // Offline installs can still isolate a failing patch and finish independent siblings.
      if (phone) {
        for (const id of batch.ids) tasks.delete(id);
        return;
      }
      const uncommitted = batch.applying && !signal.aborted && !batch.publishing;
      const conflict =
        uncommitted && operation === "install" && isReviewedConflict(error) ? error : undefined;
      const failure: ReviewedFailure =
        uncommitted && isReviewedConflict(error)
          ? { kind: error.unclearPlace ? "unclear-place" : "conflict" }
          : isDraftChanged(error)
            ? { kind: "draft-changed" }
            : reviewedFailure(error);
      // Older clients require a second catalog read to confirm an unknown failure.
      const diagnose =
        uncommitted &&
        (operation === "install" || operation === "update") &&
        failure.kind === "unknown" &&
        canExplain(error);
      const culprit =
        conflict?.modId && batch.ids.includes(conflict.modId) ? conflict.modId : undefined;
      const handoff =
        agent &&
        !controller.signal.aborted &&
        !batch.publishing &&
        (failure.kind === "conflict" ||
          failure.kind === "draft-changed" ||
          failure.kind === "no-change" ||
          failure.kind === "edits-conflict" ||
          failure.kind === "unsaved-edits" ||
          (failure.kind === "unknown" && canExplain(error, true)));
      if (handoff) {
        // Setup can fail before the compiler collects the other clicks.
        for (const [id, task] of tasks) {
          if (
            task.agent &&
            task.phase === "waiting" &&
            task.operation === "install" &&
            joins(id, appId)
          ) {
            batch.ids.push(id);
            tasks.set(id, { ...task, phase: "preparing" });
          }
        }
      }
      const split = !agent && conflict?.sourceBuild && batch.ids.length > 1;
      const retryAlone = !agent && conflict?.retryAlone && culprit && batch.ids.length > 1;
      if (!agent && !signal.aborted && !split && !retryAlone) {
        // oxlint-disable-next-line effecttsgo/global-console -- log only terminal failures, not regrouping.
        console.error(`[reviewed-installer] ${operation} failed`, error);
      }
      const left = Symbol();
      const right = Symbol();
      for (const id of batch.ids) {
        // A card cancelled or asked again while this batch unwinds now belongs to the newer request.
        const phase = tasks.get(id)?.phase;
        if (phase !== "preparing" && phase !== "building") continue;
        if (split || retryAlone || (!agent && culprit && id !== culprit)) {
          tasks.set(id, {
            ...tasks.get(id)!,
            phase: "waiting",
            ...(split && { group: batch.ids.indexOf(id) < batch.ids.length / 2 ? left : right }),
            ...(retryAlone && id === culprit && { group: left }),
          });
          continue;
        }
        tasks.set(
          id,
          controller.signal.aborted
            ? { ...tasks.get(id)!, phase: "waiting" }
            : {
                ...tasks.get(id)!,
                phase: "failed",
                failure,
                ...(diagnose && { diagnosis: "pending" }),
                ...(handoff && !batch.applying && { needsSetup: true }),
                ...(handoff
                  ? { conflicts: batch.ids }
                  : conflict
                    ? { conflicts: culprit ? [culprit] : batch.ids }
                    : {}),
                error:
                  ((!agent || failure.kind === "mailcraft-running") && error instanceof Error) ||
                  needsUser(error)
                    ? error.message
                    : "Installation failed.",
              },
        );
      }
    } finally {
      reserved -= charge;
      running.delete(appId);
      start();
      try {
        if (driver.jobs) await save();
      } finally {
        settleIdle(appId);
      }
    }
  }
  function start() {
    if (closed) return;
    for (const [id, task] of tasks) {
      const row = find(id);
      if (!row || running.has(row.appId) || task.phase !== "waiting") continue;
      // A cancelled build can finish committing before it reports success. Never retarget
      // an Undo queued for the old group to the newly committed change.
      if (task.operation === "undo" && !row.canUndo) {
        tasks.delete(id);
        continue;
      }
      const { appId } = row;
      const batch = { ids: [id], operation: task.operation, controller: new AbortController() };
      if (task.operation === "install") {
        batch.ids = [...tasks]
          .filter(
            ([key, t]) =>
              t.group === task.group &&
              t.agent === task.agent &&
              t.operation === "install" &&
              t.phase === "waiting" &&
              (key === id || (!row.live && joins(key, appId))),
          )
          .map(([key]) => key);
      }
      if (task.operation === "undo")
        batch.ids = items.filter((i) => i.appId === appId && i.canUndo).map((i) => i.id);
      running.set(appId, batch);
      for (const key of batch.ids)
        tasks.set(key, {
          ...(task.operation === "undo" ? task : tasks.get(key)!),
          phase: "preparing",
        });
      void run(appId, batch);
    }
  }
  async function handle(
    action: ReviewedCommand,
    requested: readonly string[] = [],
    expectedAttempt?: string,
    agent = false,
    phone?: PhoneCommit,
  ) {
    if (closed) throw new Error("Launcher closed.");
    if (action === "reviewedList") {
      await refresh();
      return status();
    }
    if (action === "reviewedRetry" && !busy()) await refresh();
    const ids =
      action === "reviewedRetry" || action === "reviewedCancel" ? requested.map(taskId) : requested;
    if (action === "reviewedCancel") {
      for (const [id, task] of tasks) {
        if ((ids.length && !ids.includes(id)) || !pending(task)) continue;
        if (expectedAttempt && task.attemptId !== expectedAttempt) continue;
        const appId = find(id)!.appId;
        const batch = running.get(appId);
        if (task.operation === "undo") {
          if (batch?.operation === "undo" && batch.publishing) continue;
          // Undo is atomic for an app's last group change; cancelling one card cancels the whole undo.
          for (const [key, entry] of tasks) {
            if (entry.operation === "undo" && pending(entry) && find(key)?.appId === appId) {
              tasks.set(key, { ...entry, phase: "cancelled" });
            }
          }
          if (batch?.operation === "undo") batch.controller.abort();
          continue;
        }
        if (batch?.ids.includes(id) && batch.publishing) continue;
        tasks.set(id, { ...task, phase: "cancelled" });
        if (batch?.ids.includes(id)) batch.controller.abort();
      }
      await save();
      return status();
    }
    if (refreshing) await refreshing;
    if (!items.length || phone) await refresh();
    const selected =
      action === "reviewedUndo"
        ? items.filter((i) => i.appId === ids[0] && i.canUndo).map((i) => i.id)
        : action === "reviewedRetry"
          ? [...tasks]
              .filter(
                ([id, t]) =>
                  !pending(t) &&
                  (!expectedAttempt || t.attemptId === expectedAttempt) &&
                  (!ids.length || ids.includes(id)),
              )
              .map(([id]) => id)
          : [...new Set(ids)];
    // Retry on a failure that already reconciled to installed is done, not an error.
    if (action === "reviewedRetry" && !selected.length) return status();
    if (
      !selected.length ||
      ((action === "reviewedRemove" || action === "reviewedUpdate") && selected.length !== 1)
    )
      throw new Error("Choose an available mod.");
    const requests = selected.map((id) => {
      const row = find(id);
      const operation: Operation =
        action === "reviewedUndo"
          ? "undo"
          : action === "reviewedUpdate"
            ? "update"
            : action === "reviewedRemove"
              ? "remove"
              : action === "reviewedRetry"
                ? tasks.get(id)!.operation
                : "install";
      if (!row || row.disabledReason || (operation === "undo" && !row.canUndo))
        throw new Error(row?.disabledReason ?? "This version needs review. Refresh the catalog.");
      if (operation === "install" && undoOnly(row)) throw reviewedBlock("stale-revision");
      if (removing.has(row.appId)) throw new Error("Wait for this app to finish.");
      if (operation === "update" && (!row.installed || !row.replacement))
        throw reviewedBlock("stale-revision");
      const previous = tasks.get(id);
      if (
        phone &&
        (running.has(row.appId) ||
          (previous && pending(previous)) ||
          row.id !== phone.mod?.id ||
          row.appId !== phone.mod.appId ||
          row.installed !== phone.mod.installed ||
          reviewedPatchDigest(row) !== phone.mod.patchDigest)
      )
        throw reviewedBlock("stale-revision");
      if (
        operation === "update" &&
        previous &&
        pending(previous) &&
        previous.operation !== "update"
      )
        throw new Error("Wait for this app to finish.");
      const activeBatch = running.get(row.appId);
      if (
        operation !== "install" &&
        operation !== "update" &&
        activeBatch &&
        !activeBatch.controller.signal.aborted
      )
        throw new Error("Wait for this app to finish.");
      return { row, operation };
    });
    for (const { row, operation } of requests) {
      const prev = tasks.get(row.id);
      if (prev && pending(prev)) continue;
      if (operation !== "undo" && row.installed === (operation === "install")) {
        if (prev?.phase === "failed") tasks.delete(row.id);
        continue;
      }
      // Undo replaces the failed Get on the card that carries it, so its progress and Retry show.
      if (operation === "undo" && row.undoCard) tasks.delete(row.undoCard);
      committed.delete(row.id);
      tasks.set(row.id, {
        attemptId: SecureRandom.uuidV4Unsafe(),
        ...(phone && { phone, group: Symbol() }),
        ...(agent && operation === "install" && { agent: true }),
        operation,
        phase: "waiting",
        ...(operation === "update" && {
          replacementId: row.replacement!.id,
          update: { appId: row.appId, revision: updateRevision(row.patch, row.replacement!.patch) },
        }),
      });
    }
    start();
    if (driver.jobs) await save();
    return status();
  }
  return {
    status,
    handle,
    claimDiagnosis,
    async removeApp(appId: string, remove: () => Promise<void>) {
      await refresh();
      if (running.has(appId) || removing.has(appId))
        throw new Error("Wait for the mod changes to finish.");
      removing.add(appId);
      try {
        await remove();
        for (const row of items) {
          if (row.appId !== appId) continue;
          tasks.delete(row.id);
          committed.delete(row.id);
          row.installed = false;
          row.canUndo = false;
          delete row.replacement;
        }
        await save();
      } finally {
        removing.delete(appId);
      }
    },
    busy,
    // Resolve progress recipients from the same catalog used by handle. Re-scanning the
    // workspaces here can queue a warm Get behind the very build it should join.
    async appIds(ids: readonly string[]) {
      if (refreshing) await refreshing;
      if (!items.length) await refresh();
      return new Set(items.filter((row) => ids.includes(row.id)).map((row) => row.appId));
    },
    canAdaptUpdate(id: string, attemptId: string, row: ReviewedItem) {
      const task = tasks.get(id);
      return (
        !!task?.update &&
        task.attemptId === attemptId &&
        task.phase === "failed" &&
        task.failure?.kind === "conflict" &&
        task.replacementId === id &&
        row.appId !== "t3" &&
        matchesUpdate(row, task.update, id)
      );
    },
    installAttempts(ids: readonly string[]) {
      return ids.map((id) => {
        const task = tasks.get(id);
        if (!task || task.operation !== "install" || task.phase !== "failed")
          throw new Error("The mod selection changed.");
        return task.attemptId;
      });
    },
    adaptationIds(id: string) {
      const row = find(id);
      if (!row || row.installed || running.has(row.appId)) return;
      return conflicts(row);
    },
    clearFailure(ids: readonly string[], applied?: ReviewedItem) {
      for (const id of ids) {
        const task = tasks.get(id);
        if (task?.phase !== "failed") continue;
        tasks.delete(id);
        // An unrelated build can postpone the next catalog scan. Publish the
        // same per-attempt outcome as the deterministic path immediately.
        const row = find(id);
        if (!row || !applied || row.appId !== applied.appId) continue;
        row.installed = true;
        if (row.id === applied.id) row.patch = applied.patch;
        delete row.replacement;
        for (const item of items) {
          if (item.appId === row.appId) item.canUndo = ids.includes(item.id);
        }
        committed.set(id, {
          attempt: {
            id: task.attemptId,
            requestedId: id,
            operation: task.operation,
            phase: "committed",
          },
          installed: true,
          patch: row.patch,
        });
      }
      void save();
    },
    active: (id: string) => running.has(id),
    /** Names the mod's current patch. The id alone can stay the same across patches. */
    async patchDigest(appId: string, id: string, fresh = true) {
      if (fresh) await refresh();
      const row = find(id);
      return row?.appId === appId ? NodeCrypto.hash("sha256", row.patch) : undefined;
    },
    // Resolves once no batch is running for the app, including any queued batch that follows it.
    idle(appId: string) {
      if (!running.has(appId) || closed) return Promise.resolve();
      const { promise, resolve } = Promise.withResolvers<void>();
      idleWaiters.set(appId, [...(idleWaiters.get(appId) ?? []), resolve]);
      return promise;
    },
    // A batch commits its rows together only after the saved edition succeeds.
    activePatches(appId: string) {
      if (!running.has(appId)) return;
      return new Map(
        items.filter((row) => row.appId === appId).map((row) => [row.patch, row.installed]),
      );
    },
    close() {
      closed = true;
      untrack();
      for (const batch of running.values()) batch.controller.abort();
      for (const appId of idleWaiters.keys()) settleIdle(appId);
      return driver.jobs?.drain();
    },
  };
}
