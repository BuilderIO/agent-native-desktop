import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  ThreadId,
  type OrchestrationV2Run,
  type ScopedThreadRef,
  type PhoneProgress,
} from "@t3tools/contracts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { readThreadShell } from "~/state/entities";
import { source } from "./sourceClient";
import { buildSourceEdits } from "./applySourceDraft";
import {
  sourceOwner,
  clearBackgroundSourceThread,
  latestSourceTurn,
  readSourceDigest,
  recordTurnSaveReceipt,
  settledSourceTurns,
  turnSaveReceipt,
} from "./sourceTurn";
import type { SourceTurn } from "./requestedSourceEdit";

export async function settleSourceTurn(
  { projection, run, environmentId }: SourceTurn,
  messageId: string,
) {
  const baseline = sourceOwner(messageId);
  if (!baseline) return;
  const { id, workspace, background } = baseline;
  const ref = { environmentId, threadId: run.threadId };
  const owns = () =>
    latestSourceTurn(id, workspace)?.messageId === messageId &&
    !readThreadShell(ref)?.source.latestRunStopRequested;
  let receipt = turnSaveReceipt(messageId);
  if (receipt?.status === "building") {
    await receipt.promise;
    receipt = turnSaveReceipt(messageId);
  }
  if (
    (receipt && receipt.status !== "refused") ||
    !owns() ||
    baseline.listingRequested ||
    run.status !== "completed"
  )
    return;
  await settledSourceTurns(id, workspace, run.threadId);
  const after = await readSourceDigest(id, workspace);
  if (!after?.digest || !owns() || after.stamp !== baseline.stamp) return;
  baseline.finalDigest = after.digest;
  // A refused apply can predate the final patch. Only retry an actual repair.
  if (
    receipt &&
    !(receipt.reason === "failed" && receipt.digest && receipt.digest !== after.digest)
  ) {
    if (!receipt.digest)
      recordTurnSaveReceipt(messageId, {
        ...receipt,
        reason: receipt.reason === "clean" ? "changed" : receipt.reason,
        digest: after.digest,
      });
    return;
  }
  const attempts = projection.attempts.filter((a) => a.runId === run.id);
  if (
    baseline.digest !== "" ||
    projection.thread.runtimeMode !== "auto" ||
    projection.thread.interactionMode !== "default" ||
    !attempts.length ||
    attempts.some((a) => a.startedModes?.runtimeMode !== "auto") ||
    projection.messages.findLast((m) => m.role === "user")?.id !== messageId
  ) {
    recordTurnSaveReceipt(messageId, {
      status: "refused",
      reason: "baseline",
      digest: after.digest,
    });
    return;
  }
  await buildSourceEdits(
    id,
    workspace,
    after.digest,
    messageId,
    id === "t3" ? undefined : { thread: scopedThreadKey(ref) },
    owns,
    background,
  );
}

export function phoneProgress(messageId: string, progress: PhoneProgress) {
  return source({ action: "phoneProgress", ownerMessageId: messageId, progress }).then(
    (reply) => reply.applied === true,
  );
}
// After a reload the background chat may have no subscribers. Wait for this
// message, even when the first snapshot already contains a different Mac run.
export async function stopPhoneTurn(ref: ScopedThreadRef, messageId: string, timeoutMs: number) {
  const atom = environmentThreadDetails.quietThreadAtom(ref);
  const matches = (run: OrchestrationV2Run) => run.userMessageId === messageId;
  const release = appAtomRegistry.mount(atom);
  try {
    await waitForAtomValue({
      registry: appAtomRegistry,
      atom,
      predicate: (detail) => !!detail?.projection.runs.some(matches),
      timeoutMs,
    });
    const run = appAtomRegistry.get(atom)?.projection.runs.find(matches);
    if (!run) return false;
    if (["queued", "running", "preparing", "starting", "waiting"].includes(run.status))
      await interruptOwnedRun(ref, run);
    return true;
  } finally {
    release();
  }
}

async function interruptOwnedRun(ref: ScopedThreadRef, run: OrchestrationV2Run) {
  // Legacy checkpoint capture can report waiting after the provider already
  // finished. The Mac cancelled publication, and there is no provider to stop.
  if (
    run.status === "waiting" &&
    !appAtomRegistry
      .get(environmentThreadDetails.quietThreadAtom(ref))
      ?.projection.providerTurns.some(
        (t) => t.runAttemptId === run.activeAttemptId && t.status === "running",
      )
  )
    return;
  const queued = run.status === "queued";
  const result = await runAtomCommand(
    appAtomRegistry,
    queued ? threadEnvironment.cancelQueuedRun : threadEnvironment.interruptTurn,
    {
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, runId: run.id, ...(!queued && { holdQueue: false }) },
    },
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw new Error("Couldn’t stop this change.");
}

export function observeLocalSourceTurn(thread: string, messageId: string) {
  const environmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  if (environmentId)
    return observeSourceTurn(
      { environmentId, threadId: ThreadId.make(thread) },
      messageId,
      "local",
    );
}

// Subscribe at dispatch or preparation, never when displaying history.
export function observeSourceTurn(
  ref: ScopedThreadRef,
  messageId: string,
  mode: "local" | "phone" | "recover" | "install",
) {
  const phone = mode !== "local";
  const recover = mode === "recover";
  const atom = environmentThreadDetails.quietThreadAtom(ref);
  const { threadId } = ref;
  let last: string | undefined;
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    clearTimeout(timeout);
    if (phone) clearBackgroundSourceThread(scopedThreadKey(ref), messageId);
  };
  const fail = () => {
    finish();
    if (phone && mode !== "install")
      void phoneProgress(messageId, {
        threadId,
        state: "failed",
        reason: "Couldn’t check this change.",
      }).catch(() => {});
  };
  const check = async () => {
    const projection = appAtomRegistry.get(atom)?.projection;
    if (closed || !projection) return;
    const message = projection.messages.find((m) => m.id === messageId);
    const run = projection.runs.find(
      (r) => r.userMessageId === messageId || (!phone && r.id === message?.runId),
    );
    if (!run) return;
    const question =
      phone &&
      projection.runtimeRequests.some(
        (request) =>
          request.status === "pending" &&
          request.kind === "user_input" &&
          (request.nodeId === run.rootNodeId ||
            projection.nodes.some((n) => n.id === request.nodeId && n.runId === run.id)),
      );
    const status = question ? run.status + ":question" : run.status;
    if (last === status) return;
    clearTimeout(timeout);
    last = status;
    const runId = run.id;
    const report = (state: PhoneProgress["state"]) =>
      phone ? phoneProgress(messageId, { threadId, runId, state }) : Promise.resolve(true);
    if (run.status === "queued" && phone) {
      // Ignore the cancellation notification. This was a busy rejection before acceptance.
      finish();
      await interruptOwnedRun(ref, run);
      await phoneProgress(messageId, {
        threadId,
        runId,
        state: "busy",
        reason: "Another change is in progress.",
      });
      return;
    }
    if (["queued", "preparing", "starting", "running", "waiting"].includes(run.status)) {
      if (!(await report(question ? "question" : "working"))) {
        await interruptOwnedRun(ref, run);
        finish();
      }
      return;
    }
    // The tool may time out while the installer still owns a live build.
    // Only its result can finish a mod request.
    if (mode === "install") return finish();
    unsubscribe();
    clearTimeout(timeout);
    if (run.status === "completed" && !recover)
      await settleSourceTurn({ environmentId: ref.environmentId, projection, run }, messageId);
    const receipt = turnSaveReceipt(messageId);
    // A replacement renderer has no pre-edit baseline. Never adopt unrelated
    // checkout changes by treating the current files as the original baseline.
    if (recover && run.status === "completed" && receipt?.status !== "saved") {
      await phoneProgress(messageId, {
        threadId,
        runId,
        state: "not_saved",
        reason: "No changes saved. Check the app on your Mac for unfinished changes.",
      });
    } else if (receipt?.status !== "saved")
      await report(
        run.status === "failed" ? "failed" : run.status === "completed" ? "not_saved" : "stopped",
      );
    finish();
  };
  const changed = () => {
    void check().catch(fail);
  };
  const unsubscribe = appAtomRegistry.subscribe(atom, changed);
  const timeout = setTimeout(fail, recover ? 15000 : 3600000);
  changed();
  return finish;
}
