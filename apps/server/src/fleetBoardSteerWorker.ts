import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FleetBoardError,
  type FleetBoardMentionEvent,
  type FleetBoardQueuedSteer,
} from "@t3tools/contracts/fleetBoard";
import {
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as FleetBoardBridge from "./fleetBoardBridge.ts";
import { isActiveRun } from "./orchestration-v2/CommandPolicy.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "./serverActivation.ts";

const FLEET_BOARD_POLL_INTERVAL = Duration.seconds(5);
const MAX_CANDIDATE_THREADS_TO_INSPECT = 25;

const TERMINAL_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);

interface ThreadSteerInspectionRecords {
  readonly thread: {
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly archivedAt: unknown;
    readonly activeProviderThreadId: string | null;
    readonly settledAt: unknown;
  };
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly providerSessions: ReadonlyArray<OrchestrationV2ProviderSession>;
}

type ThreadSendFailure = Effect.Error<
  ReturnType<ThreadManagement.ThreadManagementService["Service"]["sendToThread"]>
>;

export interface OrchestrationSteerRuntime {
  readonly listProjectThreads: (input: { readonly includeSubagents: boolean }) => Effect.Effect<
    ReadonlyArray<{
      readonly id: ThreadId;
      readonly projectId: ProjectId;
      readonly settledAt: unknown;
    }>,
    ThreadManagement.ThreadManagementError | FleetBoardError
  >;
  readonly getThreadRecords: (
    threadId: ThreadId,
    fields: readonly ["runs", "providerThreads", "providerTurns", "providerSessions"],
  ) => Effect.Effect<
    ThreadSteerInspectionRecords,
    ProjectionStore.ProjectionStoreV2Error | FleetBoardError
  >;
  readonly sendToThread: (
    input: ThreadManagement.ThreadManagementSendInput,
  ) => Effect.Effect<
    Pick<ThreadManagement.ThreadManagementSendResult, "delivery">,
    ThreadSendFailure | FleetBoardError
  >;
  readonly getTargetActor?: () => Effect.Effect<string | null>;
  readonly resolveBoundThreadId?: (
    boardThreadId: string,
    boardUrl?: string | null,
  ) => Effect.Effect<ThreadId | null>;
}

function resolveSessionSteerState(
  records: ThreadSteerInspectionRecords,
): FleetBoardBridge.FleetBoardActiveLocalSession {
  const activeRun = records.runs
    .filter(isActiveRun)
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];

  if (activeRun === undefined) {
    return {
      threadId: records.thread.id,
      projectId: records.thread.projectId,
      isTurnActive: false,
      supportsActiveSteering: false,
    };
  }

  const hasRunningProviderTurn =
    activeRun.status === "running" &&
    activeRun.activeAttemptId !== null &&
    records.providerTurns.some(
      (turn) => turn.runAttemptId === activeRun.activeAttemptId && turn.status === "running",
    );

  const providerThread = records.providerThreads.find(
    (candidate) => candidate.id === activeRun.providerThreadId,
  );
  const providerSession =
    providerThread?.providerSessionId == null
      ? undefined
      : records.providerSessions.find(
          (candidate) => candidate.id === providerThread.providerSessionId,
        );

  return {
    threadId: records.thread.id,
    projectId: records.thread.projectId,
    isTurnActive: true,
    supportsActiveSteering:
      hasRunningProviderTurn && providerSession?.capabilities.turns.supportsActiveSteering === true,
  };
}

function formatFleetBoardSteerMessage(steer: FleetBoardQueuedSteer): string {
  const prefix =
    steer.event.urgency === "send_now"
      ? `[Fleet Board steer from ${steer.event.sender}]`
      : `[Fleet Board @mention from ${steer.event.sender}]`;
  const threadSuffix =
    steer.event.boardThreadId !== null ? ` (board thread ${steer.event.boardThreadId})` : "";
  return `${prefix}${threadSuffix}\n${steer.event.body}`;
}

function isNoSteerableRunError(cause: ThreadSendFailure | FleetBoardError): boolean {
  return cause._tag === "ThreadManagementNoSteerableRunError";
}

function toDeliveryFleetBoardError(
  threadId: string,
  cause: ThreadSendFailure | FleetBoardError,
): FleetBoardError {
  if (cause._tag === "FleetBoardError") {
    return cause;
  }
  return new FleetBoardError({
    reason: "storage",
    message: `Could not deliver Fleet Board steer to local thread ${threadId}: ${cause.message}`,
    cause,
  });
}

/**
 * Adapts the live orchestration runtime into a `FleetBoardSteerConsumer`.
 * Strictly enforces the Gas Town Crew rule (`killsSession: false`): dispatches
 * only `"steer"` (for `steer_at_tool_boundary`) or `"queue"` (for `queue_after_turn`
 * and `deliver_immediate`), never `"restart"` or interrupt/force-stop.
 */
export function makeOrchestrationSteerConsumer(
  runtime: OrchestrationSteerRuntime,
): FleetBoardBridge.FleetBoardSteerConsumer {
  const inspectThread = (threadId: ThreadId) =>
    runtime
      .getThreadRecords(threadId, ["runs", "providerThreads", "providerTurns", "providerSessions"])
      .pipe(Effect.orElseSucceed(() => null));

  // One drain resolves every queued steer back to back; they share one scan of local threads
  // instead of each listing and inspecting them again.
  const scanUniqueActiveSession = Effect.fn("FleetBoardSteerWorker.scanUniqueActiveSession")(
    function* () {
      // Only unsettled threads can be eligible, so the inspection cap counts those, not history.
      const activeThreads = (yield* runtime
        .listProjectThreads({ includeSubagents: false })
        .pipe(Effect.orElseSucceed(() => []))).filter((thread) => thread.settledAt === null);

      if (activeThreads.length > MAX_CANDIDATE_THREADS_TO_INSPECT) {
        return null;
      }

      let uniqueSession: FleetBoardBridge.FleetBoardActiveLocalSession | null = null;
      for (const candidate of activeThreads) {
        const records = yield* inspectThread(candidate.id);
        // An unreadable candidate might be the other eligible session, so nothing is unique.
        if (records === null) return null;
        if (records.thread.archivedAt !== null) continue;
        const state = resolveSessionSteerState(records);
        const isEligible =
          state.isTurnActive ||
          (records.thread.settledAt === null && records.thread.activeProviderThreadId !== null);
        if (!isEligible) continue;
        if (uniqueSession !== null) {
          return null;
        }
        uniqueSession = state;
      }

      return uniqueSession;
    },
  );
  // Keyed by the drain's resolution context, which the bridge creates once per drain.
  const scansByDrain = new WeakMap<object, FleetBoardBridge.FleetBoardActiveLocalSession | null>();
  const uniqueActiveSession = Effect.fn("FleetBoardSteerWorker.uniqueActiveSession")(function* (
    drain: object | undefined,
  ) {
    if (drain !== undefined && scansByDrain.has(drain)) return scansByDrain.get(drain) ?? null;
    const session = yield* scanUniqueActiveSession();
    if (drain !== undefined) scansByDrain.set(drain, session);
    return session;
  });

  const resolveSession = Effect.fn("FleetBoardSteerWorker.resolveSession")(function* (
    event: FleetBoardMentionEvent,
    context?: FleetBoardBridge.FleetBoardSteerResolutionContext,
  ) {
    const expectedActor =
      context?.actorName !== undefined
        ? context.actorName
        : runtime.getTargetActor !== undefined
          ? yield* runtime.getTargetActor()
          : null;

    if (
      event.targetActor !== null &&
      expectedActor !== null &&
      event.targetActor.trim().toLowerCase() !== expectedActor.trim().toLowerCase()
    ) {
      return null;
    }

    if (event.localThreadId !== null) {
      // The board names this thread, so it must also name this actor to be let in.
      if (event.targetActor === null || expectedActor === null) return null;
      const target = yield* inspectThread(ThreadId.make(event.localThreadId));
      if (target === null || target.thread.archivedAt !== null) {
        return null;
      }
      return resolveSessionSteerState(target);
    }

    // A bound board thread is shared by everyone on it, so it too needs this actor named.
    if (
      event.boardThreadId !== null &&
      event.targetActor !== null &&
      expectedActor !== null &&
      runtime.resolveBoundThreadId !== undefined
    ) {
      const boundThreadId = yield* runtime.resolveBoundThreadId(
        event.boardThreadId,
        context?.boardUrl,
      );
      if (boundThreadId !== null) {
        const target = yield* inspectThread(boundThreadId);
        if (target === null || target.thread.archivedAt !== null) {
          return null;
        }
        return resolveSessionSteerState(target);
      }
    }

    // Without an explicit thread binding, require a matching targetActor and a single unambiguous session.
    if (event.targetActor === null || expectedActor === null) {
      return null;
    }

    return yield* uniqueActiveSession(context);
  });

  const deliverSteer = Effect.fn("FleetBoardSteerWorker.deliverSteer")(function* (
    session: FleetBoardBridge.FleetBoardActiveLocalSession,
    steer: FleetBoardQueuedSteer,
    context?: FleetBoardBridge.FleetBoardSteerResolutionContext,
  ): Effect.fn.Return<FleetBoardBridge.FleetBoardSteerDeliveryOutcome, FleetBoardError> {
    const projectId = session.projectId;
    if (projectId === undefined) {
      return yield* new FleetBoardError({
        reason: "storage",
        message: `Resolved local session ${session.threadId} is missing projectId.`,
      });
    }

    // Command receipts are durable, so a reused event id on another board must not replay one.
    const boardScope = context?.boardUrl
      ? `${FleetBoardBridge.fleetBoardScope(context.boardUrl)}:`
      : "";
    const baseSendInput = {
      projectId: ProjectId.make(projectId),
      commandId: CommandId.make(`fleet-board:${boardScope}steer:${steer.event.id}`),
      threadId: ThreadId.make(session.threadId),
      messageId: MessageId.make(`fleet-board:${boardScope}${steer.event.id}`),
      text: formatFleetBoardSteerMessage(steer),
      attachments: [] as const,
      createdBy: "agent" as const,
      creationSource: "server" as const,
    };

    // Never pass mode "restart" or interrupt a human-owned session.
    const sendResult =
      steer.mode === "steer_at_tool_boundary"
        ? yield* runtime.sendToThread({ ...baseSendInput, mode: "steer" }).pipe(
            Effect.catchIf(isNoSteerableRunError, () =>
              runtime.sendToThread({ ...baseSendInput, mode: "queue" }),
            ),
            Effect.mapError((cause) => toDeliveryFleetBoardError(session.threadId, cause)),
          )
        : yield* runtime
            .sendToThread({ ...baseSendInput, mode: "queue" })
            .pipe(Effect.mapError((cause) => toDeliveryFleetBoardError(session.threadId, cause)));

    const outcome: FleetBoardBridge.FleetBoardSteerDeliveryOutcome["outcome"] =
      sendResult.delivery === "steered" || sendResult.delivery === "started" ? "applied" : "queued";

    return {
      outcome,
      killsSession: false,
    } satisfies FleetBoardBridge.FleetBoardSteerDeliveryOutcome;
  });

  return {
    resolveSession,
    deliverSteer,
  };
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const bridge = yield* FleetBoardBridge.FleetBoardBridge;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const orchestrator = yield* Orchestrator.OrchestratorV2;

    const consumer = makeOrchestrationSteerConsumer({
      listProjectThreads: (input) => threads.listProjectThreads(input),
      getThreadRecords: (threadId, fields) => projections.getThreadRecords(threadId, fields),
      sendToThread: (input) => threads.sendToThread(input),
      getTargetActor: () =>
        bridge.getStatus.pipe(
          Effect.map((status) => status.actorName),
          Effect.orElseSucceed(() => null),
        ),
      resolveBoundThreadId: (boardThreadId, boardUrl) =>
        bridge
          .resolveBoundLocalThreadId(boardThreadId, boardUrl)
          .pipe(Effect.map((id) => (id !== null ? ThreadId.make(id) : null))),
    });

    const runPollCycle = Effect.gen(function* () {
      const status = yield* bridge.getStatus.pipe(Effect.orElseSucceed(() => null));
      if (status === null || !status.hasToken) {
        return;
      }

      const pollOutcome = yield* bridge.pollUnreadMentions({ consumer }).pipe(
        Effect.map((result) => ({ ok: true as const, result })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
      );

      if (!pollOutcome.ok) {
        yield* Effect.logWarning("Fleet Board mention poll failed; draining pending steers", {
          error: pollOutcome.error.message,
        });
        yield* bridge.drainSteerQueueToConsumer(consumer);
      }
    });

    yield* forkParked(
      runPollCycle.pipe(Effect.andThen(Effect.sleep(FLEET_BOARD_POLL_INTERVAL)), Effect.forever),
    );

    // When a running turn finishes, immediately drain any steers waiting for a turn boundary.
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        if (event.type !== "run.updated" || !TERMINAL_RUN_STATUSES.has(event.payload.status)) {
          return Effect.void;
        }
        return bridge.getStatus.pipe(
          Effect.flatMap((status) =>
            status.pendingSteerCount > 0
              ? bridge.drainSteerQueueToConsumer(consumer).pipe(Effect.asVoid)
              : Effect.void,
          ),
          Effect.ignore,
        );
      }),
    );
  }),
);
