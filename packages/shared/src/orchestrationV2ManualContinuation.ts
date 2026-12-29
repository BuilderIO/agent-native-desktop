import { isStoreInstallContext } from "@t3tools/contracts/composerContext";
import { isCanvasRead } from "./alwaysOnPolicy.ts";
import {
  latestExecutedRun,
  latestRootProviderFailure,
  supportsManualFailureContinuation,
} from "./orchestrationV2ThreadError.ts";
import {
  ORCHESTRATION_V2_SIGN_IN_REFUSED_FAILURE_CODE,
  isDeliveredProviderTurn,
  WORKSPACE_MISSING_ERROR_CODE,
  isDelegatedAppThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ProviderFailureClass,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";

export function unsentManualContinuationSource(
  run: Pick<OrchestrationV2Run, "manualContinuationOfRunId"> | undefined,
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
) {
  let sourceId = run?.manualContinuationOfRunId;
  if (sourceId === undefined) return undefined;
  const runs = new Map(projection.runs.map((source) => [source.id, source]));
  const acceptedAttempts = new Set(
    projection.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
  );
  const latestAttempt = (
    runId: OrchestrationV2Run["id"],
    matches: (attempt: (typeof projection.attempts)[number]) => boolean,
  ) =>
    Math.max(
      0,
      ...projection.attempts
        .filter((attempt) => attempt.runId === runId && matches(attempt))
        .map((attempt) => attempt.attemptOrdinal),
    );
  const visited = new Set<OrchestrationV2Run["id"]>();
  while (sourceId !== undefined && !visited.has(sourceId)) {
    visited.add(sourceId);
    const source = runs.get(sourceId);
    if (source === undefined) return undefined;
    const accepted = latestAttempt(sourceId, (attempt) => acceptedAttempts.has(attempt.id));
    // An accepted attempt delivered everything before it; only a later steering restart's message is unsent.
    const restarted = latestAttempt(sourceId, (attempt) => attempt.reason === "steering_restart");
    if (restarted > accepted) return source;
    if (accepted > 0) return undefined;
    if (source.manualContinuationOfRunId === undefined) return source;
    sourceId = source.manualContinuationOfRunId;
  }
  return undefined;
}

type ContinuationProjection = Pick<
  OrchestrationV2ThreadProjection,
  "providerThreads" | "providerSessions" | "runs" | "attempts" | "providerTurns" | "messages"
> & {
  thread: Pick<
    OrchestrationV2ThreadProjection["thread"],
    "id" | "archivedAt" | "deletedAt" | "handoff" | "lineage" | "delegatedFrom"
  >;
  turnItems: Parameters<typeof latestRootProviderFailure>[1];
};

export function manualContinuationRunId(
  projection: ContinuationProjection,
  visibleFailure?: OrchestrationV2ProviderFailureClass | null,
) {
  const run = latestExecutedRun(projection.runs);
  if (!run || (run.status !== "interrupted" && run.status !== "failed")) return null;
  const failure = latestRootProviderFailure(run, projection.turnItems);
  const refused = failure?.code === ORCHESTRATION_V2_SIGN_IN_REFUSED_FAILURE_CODE;
  if (
    run.status === "failed" &&
    failure?.code !== WORKSPACE_MISSING_ERROR_CODE &&
    ((visibleFailure !== undefined && visibleFailure !== failure?.class) ||
      (!refused && !supportsManualFailureContinuation(failure?.class)))
  )
    return null;
  const sessionId = projection.providerThreads.find(
    (thread) => thread.id === run.providerThreadId,
  )?.providerSessionId;
  const session =
    sessionId == null
      ? projection.providerSessions.findLast(
          (session) => session.providerInstanceId === run.providerInstanceId,
        )
      : projection.providerSessions.find((session) => session.id === sessionId);
  const driver = session?.driver ?? run.providerInstanceId;
  if (refused && driver !== "codex" && driver !== "claudeAgent") return null;
  const transportRetry = refused || failure?.class === "transport_error";
  if (transportRetry) {
    const { thread, messages } = projection;
    const prompt = messages.find((message) => message.id === run.userMessageId);
    if (
      thread.archivedAt != null ||
      thread.deletedAt != null ||
      thread.handoff?.state === "departing" ||
      thread.handoff?.state === "departed" ||
      isDelegatedAppThread(thread) ||
      isCanvasRead(thread.id) ||
      isStoreInstallContext(prompt?.context) ||
      continuationStartRetryDelayMs(run, projection) !== undefined ||
      session?.driver === "cursor" ||
      run.providerInstanceId === "cursor"
    )
      return null;
  }
  const nativeResume = session?.capabilities.turns.supportsNativeResume;
  // Older servers omitted this capability. Keep their existing Resume action, but only
  // offer a transport retry for a delivered prompt when the provider confirms support.
  return (transportRetry ? nativeResume === true : nativeResume !== false) ||
    unsentManualContinuationSource({ manualContinuationOfRunId: run.id }, projection) !== undefined
    ? run.id
    : null;
}

/** The provider never accepted this continuation's prompt, so starting it again repeats nothing. */
export function continuationFailedBeforePrompt(
  run: Pick<OrchestrationV2Run, "status" | "activeAttemptId" | "restartContinuationOfRunId">,
  providerTurns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "runAttemptId" | "promptDropped">>,
): boolean {
  return (
    run.status === "failed" &&
    run.restartContinuationOfRunId !== undefined &&
    !providerTurns.some(
      (turn) => turn.runAttemptId === run.activeAttemptId && isDeliveredProviderTurn(turn),
    )
  );
}

const CONTINUATION_START_RETRY_DELAYS_MS = [60_000, 180_000];

/** Backoff before restarting a continuation that failed to start, or undefined to let it fail. */
export function continuationStartRetryDelayMs(
  run: OrchestrationV2Run,
  projection: {
    readonly runs: ReadonlyArray<OrchestrationV2Run>;
    readonly providerTurns: ReadonlyArray<
      Pick<OrchestrationV2ProviderTurn, "runAttemptId" | "promptDropped">
    >;
    readonly turnItems: Parameters<typeof latestRootProviderFailure>[1];
  },
): number | undefined {
  if (!continuationFailedBeforePrompt(run, projection.providerTurns)) return;
  // These fail the same way however often they start.
  const failure = latestRootProviderFailure(run, projection.turnItems);
  if (failure?.code === ORCHESTRATION_V2_SIGN_IN_REFUSED_FAILURE_CODE) return;
  const failureClass = failure?.class;
  if (
    failureClass === "usage_limit" ||
    failureClass === "permission_error" ||
    failureClass === "validation_error"
  )
    return;
  let failedStarts = 0;
  for (
    let current: OrchestrationV2Run | undefined = run;
    current !== undefined && continuationFailedBeforePrompt(current, projection.providerTurns);
    current = projection.runs.find(
      (candidate) => candidate.id === current?.restartContinuationOfRunId,
    )
  )
    failedStarts += 1;
  return CONTINUATION_START_RETRY_DELAYS_MS[failedStarts - 1];
}
