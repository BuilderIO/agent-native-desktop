import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { type ProviderReplayEntry } from "@t3tools/contracts/orchestrationV2";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { makeProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import {
  materializeReplayTranscriptWorkspace,
  readProviderReplayTranscript,
} from "@t3tools/provider-testing/replayTranscript";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";

import * as AppActionApprovalState from "../src/agentNativeApps/AppActionApprovalState.ts";
import * as DesktopUpdateSafety from "../src/desktopUpdate/DesktopUpdateSafety.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import {
  claudeBackgroundWakeResultLabel,
  ClaudeOrchestratorReplayHarness,
  makeClaudeRestartReplayHarness,
} from "../src/orchestration-v2/Adapters/ClaudeAdapter.testkit.ts";
import { CodexOrchestratorReplayHarness } from "../src/orchestration-v2/Adapters/CodexAdapter.testkit.ts";
import * as EffectOutbox from "../src/orchestration-v2/EffectOutbox.ts";
import * as EffectWorker from "../src/orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../src/orchestration-v2/ThreadCommandExecutor.ts";
import { provideDeterministicTestRuntime } from "./DeterministicRuntime.ts";
import { CLAUDE_BACKGROUND_SUBAGENT_AFTER_ROOT_PROMPT } from "./fixtures/claude_background_subagent_after_root/input.ts";
import {
  CLAUDE_MODEL_SELECTION,
  CODEX_MODEL_SELECTION,
  materializeFixtureInput,
  SUBAGENT_V2_PROMPT,
} from "./fixtures/shared.ts";
import {
  runOrchestratorV2Scenario,
  type OrchestratorV2ScenarioStep,
} from "./OrchestratorScenario.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { materializeReplayTranscriptRuntimeInstructions } from "./ReplayRuntimeInstructions.ts";

const SCENARIO = "claude_background_subagent_after_root";
const CODEX_SCENARIO = "subagent_v2";
// Holds the provider after the root turn's result, before the agent reports anything more.
const AGENT_STILL_WORKING = "gate:agent-still-working";
const FOLLOW_UP_STILL_RUNNING = claudeBackgroundWakeResultLabel(1);

// The desktop's last two server requests before it stops the backends.
const restartAllowed = Effect.gen(function* () {
  const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
  const token = yield* safety.prepare;
  if (token === null) return false;
  const confirmed = yield* safety.confirm(token);
  yield* safety.cancel(token);
  return confirmed;
});

/** The recorded run, with a gate on the first frame the background agent sends after the root turn. */
const readGatedTranscript = Effect.gen(function* () {
  const recorded = yield* readProviderReplayTranscript(
    new URL(`./fixtures/${SCENARIO}/claude_transcript.ndjson`, import.meta.url),
  ).pipe(Effect.provide(NodeServices.layer));
  const frameOf = (entry: ProviderReplayEntry | undefined) =>
    (entry?.type === "emit_inbound" ? entry.frame : {}) as Record<string, any>;
  const rootResult = recorded.entries.findIndex(
    (entry) => entry.type === "emit_inbound" && entry.label === "result",
  );
  const firstAfterRoot = recorded.entries.findIndex(
    (entry, index) => index > rootResult && entry.type === "emit_inbound",
  );
  assert.isAtLeast(rootResult, 0, "transcript shape changed");
  assert.isOk(
    frameOf(recorded.entries[firstAfterRoot]).parent_tool_use_id,
    "the agent is still sending frames after the root turn",
  );
  // What Claude says about a background agent: it is on the live task roster, and backgrounded.
  const rootFrames = recorded.entries.slice(0, rootResult).map(frameOf);
  assert.isTrue(
    rootFrames.some(
      (frame) =>
        frame.subtype === "background_tasks_changed" &&
        frame.tasks.some((task: Record<string, unknown>) => task.task_type === "local_agent"),
    ),
  );
  assert.isTrue(
    rootFrames.some(
      (frame) =>
        frame.subtype === "task_started" &&
        frame.task_type === "local_agent" &&
        frame.is_backgrounded === true,
    ),
  );
  return yield* ClaudeOrchestratorReplayHarness.decodeTranscript(
    materializeReplayTranscriptRuntimeInstructions(
      {
        ...recorded,
        entries: recorded.entries.map((entry, index) =>
          index === firstAfterRoot ? { ...entry, label: AGENT_STILL_WORKING } : entry,
        ),
      },
      {
        driver: ProviderDriverKind.make("claudeAgent"),
        model: CLAUDE_MODEL_SELECTION.model,
      },
    ),
  );
});

// Its own command executor, so replay bookkeeping caught by the pause cannot refuse the restart
// by itself. Only what the server records as busy decides.
const layerRestartCheck = (layerDatabase: typeof SqlitePersistence.layerMemory) =>
  DesktopUpdateSafety.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ProjectionStore.layer.pipe(
          Layer.provide(layerDatabase),
          Layer.provide(NodeCrypto.layerDigest),
        ),
        Layer.fresh(ThreadCommandExecutor.layer),
        // The runtime's queue: a settled restart also shows every follow-up left it.
        ProviderContinuationRequests.layer,
        AppActionApprovalState.layer,
        NodeCrypto.layer,
      ),
    ),
  );

/**
 * The recorded run, reordered so the child answers after its parent's turn ended. The parent
 * therefore neither waits for the child nor reports its result.
 */
const readOutlivingCodexChild = (workspace: string) =>
  Effect.gen(function* () {
    const recorded = yield* readProviderReplayTranscript(
      new URL(`./fixtures/${CODEX_SCENARIO}/codex_transcript.ndjson`, import.meta.url),
    ).pipe(Effect.provide(NodeServices.layer));
    const frameOf = (entry: ProviderReplayEntry | undefined) =>
      (entry?.type === "emit_inbound" ? entry.frame : {}) as Record<string, any>;
    const turnOf = (method: string, matches: (threadId: string) => boolean) =>
      recorded.entries.findIndex((entry) => {
        const frame = frameOf(entry);
        return frame.method === method && matches(frame.params.threadId);
      });
    const rootThread = frameOf(recorded.entries[turnOf("turn/started", () => true)]).params
      ?.threadId;
    const childStarted = turnOf("turn/started", (threadId) => threadId !== rootThread);
    const parentCompleted = turnOf("turn/completed", (threadId) => threadId === rootThread);
    assert.isAtLeast(childStarted, 0, "transcript shape changed");
    assert.isAbove(parentCompleted, childStarted, "transcript shape changed");
    const childThread = frameOf(recorded.entries[childStarted]).params.threadId;
    const isLaterChildWork = (entry: ProviderReplayEntry, index: number) =>
      index > childStarted && frameOf(entry).params?.threadId === childThread;
    const isParentWaiting = (entry: ProviderReplayEntry) => {
      const item = frameOf(entry).params?.item;
      return (
        (item?.type === "collabAgentToolCall" && item.tool === "wait") ||
        (item?.type === "subAgentActivity" && item.kind === "completed")
      );
    };
    const held = recorded.entries.filter(isLaterChildWork);
    assert.isTrue(
      held.some((entry) => frameOf(entry).method === "turn/completed"),
      "the child's own completion is among the held frames",
    );
    return yield* CodexOrchestratorReplayHarness.decodeTranscript(
      materializeReplayTranscriptWorkspace(
        materializeReplayTranscriptRuntimeInstructions(
          {
            ...recorded,
            entries: recorded.entries.flatMap((entry, index) => {
              if (isLaterChildWork(entry, index) || isParentWaiting(entry)) return [];
              if (index !== parentCompleted) return [entry];
              return [
                entry,
                ...held.map((child, position) =>
                  position === 0 ? { ...child, label: AGENT_STILL_WORKING } : child,
                ),
              ];
            }),
          },
          { driver: ProviderDriverKind.make("codex"), model: CODEX_MODEL_SELECTION.model },
        ),
        workspace,
      ),
    );
  });

describe("automatic restart around a native background agent", () => {
  it.effect("waits for a Claude agent that outlives its turn, and for its follow-up turn", () =>
    Effect.gen(function* () {
      const transcript = yield* readGatedTranscript;
      const workspace = yield* checkpointWorkspace(SCENARIO);
      const materialized = yield* materializeFixtureInput({
        scenario: SCENARIO,
        fixtureInput: {
          steps: [{ type: "message", text: CLAUDE_BACKGROUND_SUBAGENT_AFTER_ROOT_PROMPT }],
        },
        driver: ProviderDriverKind.make("claudeAgent"),
        modelSelection: CLAUDE_MODEL_SELECTION,
      });
      const threadId = materialized.projectionThreadIds[0];
      if (threadId === undefined) {
        return yield* Effect.die("update idle scenario has no projection thread");
      }
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const rootRunId = idAllocator.derive.run({ threadId, ordinal: 1 });
      const followUpRunId = idAllocator.derive.run({ threadId, ordinal: 2 });

      const gate = makeProviderReplayGate([AGENT_STILL_WORKING, FOLLOW_UP_STILL_RUNNING]);
      const scenario = {
        name: `${SCENARIO}:update-idle`,
        transcript,
        commands: materialized.commands,
        projectionThreadIds: materialized.projectionThreadIds,
        runtimePolicyOverride: { cwd: workspace },
      };
      const layerDatabase = SqlitePersistence.layerMemory;

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const advance = (steps: ReadonlyArray<OrchestratorV2ScenarioStep>) =>
          runOrchestratorV2Scenario({ ...scenario, steps });
        const state = Effect.map(orchestrator.getThreadProjection(threadId), (projection) => ({
          runs: projection.runs.map((run) => run.status),
          agents: projection.subagents.map((agent) => agent.status),
        }));

        yield* advance([
          ...materialized.steps.filter((step) => step.type === "dispatch"),
          { type: "await_run_status", threadId, runId: rootRunId, status: "completed" },
        ]);
        assert.isTrue(yield* Effect.promise(() => gate.waitForReached(AGENT_STILL_WORKING)));
        assert.deepEqual(yield* state, { runs: ["completed"], agents: ["running"] });
        const whileAgentWorks = yield* restartAllowed;

        gate.release(AGENT_STILL_WORKING);
        yield* advance([
          { type: "await_run_status", threadId, runId: followUpRunId, status: "running" },
          {
            type: "await_run_turn_item",
            threadId,
            runId: followUpRunId,
            itemType: "assistant_message",
          },
        ]);
        assert.deepEqual((yield* state).runs, ["completed", "running"]);
        const whileFollowUpRuns = yield* restartAllowed;

        gate.release(FOLLOW_UP_STILL_RUNNING);
        yield* advance([
          { type: "await_run_status", threadId, runId: followUpRunId, status: "completed" },
          { type: "await_no_background_work", threadId },
        ]);
        assert.deepEqual(yield* state, {
          runs: ["completed", "completed"],
          agents: ["completed"],
        });
        const onceSettled = yield* restartAllowed;

        // Asserted together so one failing run still shows the follow-up and settled controls.
        assert.deepEqual(
          { whileAgentWorks, whileFollowUpRuns, onceSettled },
          { whileAgentWorks: false, whileFollowUpRuns: false, onceSettled: true },
        );
      }).pipe(
        Effect.ensuring(Effect.sync(() => gate.releaseAll())),
        Effect.provide(
          Layer.merge(
            ProviderReplayHarness.layerProviderReplay(scenario, ClaudeOrchestratorReplayHarness, {
              databaseLayer: layerDatabase,
              replayGate: gate,
            }),
            layerRestartCheck(layerDatabase),
          ),
        ),
      );
    }).pipe(
      provideDeterministicTestRuntime,
      Effect.provide(
        IdAllocator.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  // No continuation worker here, so the parent's follow-up turn is not part of this case.
  it.effect("waits for a Codex agent that outlives its parent turn", () =>
    Effect.gen(function* () {
      const workspace = yield* checkpointWorkspace(CODEX_SCENARIO);
      const transcript = yield* readOutlivingCodexChild(workspace);
      const materialized = yield* materializeFixtureInput({
        scenario: CODEX_SCENARIO,
        fixtureInput: { steps: [{ type: "message", text: SUBAGENT_V2_PROMPT }] },
        driver: ProviderDriverKind.make("codex"),
        modelSelection: CODEX_MODEL_SELECTION,
      });
      const threadId = materialized.projectionThreadIds[0];
      if (threadId === undefined) {
        return yield* Effect.die("update idle scenario has no projection thread");
      }
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const rootRunId = idAllocator.derive.run({ threadId, ordinal: 1 });

      const gate = makeProviderReplayGate([AGENT_STILL_WORKING]);
      const scenario = {
        name: `${CODEX_SCENARIO}:update-idle`,
        transcript,
        commands: materialized.commands,
        projectionThreadIds: materialized.projectionThreadIds,
        runtimePolicyOverride: { cwd: workspace },
      };
      const layerDatabase = SqlitePersistence.layerMemory;

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const advance = (steps: ReadonlyArray<OrchestratorV2ScenarioStep>) =>
          runOrchestratorV2Scenario({ ...scenario, steps });
        const state = Effect.map(orchestrator.getThreadProjection(threadId), (projection) => ({
          runs: projection.runs.map((run) => run.status),
          agents: projection.subagents.map((agent) => agent.status),
        }));

        yield* advance([
          ...materialized.steps.filter((step) => step.type === "dispatch"),
          { type: "await_run_status", threadId, runId: rootRunId, status: "completed" },
        ]);
        assert.isTrue(yield* Effect.promise(() => gate.waitForReached(AGENT_STILL_WORKING)));
        assert.deepEqual(yield* state, { runs: ["completed"], agents: ["running"] });
        const whileAgentWorks = yield* restartAllowed;

        gate.release(AGENT_STILL_WORKING);
        yield* advance([{ type: "await_no_background_work", threadId }]);
        assert.deepEqual(yield* state, { runs: ["completed"], agents: ["completed"] });
        const onceSettled = yield* restartAllowed;

        assert.deepEqual(
          { whileAgentWorks, onceSettled },
          { whileAgentWorks: false, onceSettled: true },
        );
      }).pipe(
        Effect.ensuring(Effect.sync(() => gate.releaseAll())),
        Effect.provide(
          Layer.merge(
            ProviderReplayHarness.layerProviderReplay(scenario, CodexOrchestratorReplayHarness, {
              databaseLayer: layerDatabase,
              continuationRequests: Layer.succeed(
                ProviderContinuationRequests.ProviderContinuationRequests,
                {
                  offer: () => Effect.void,
                  take: Effect.never,
                },
              ),
              replayGate: gate,
            }),
            layerRestartCheck(layerDatabase),
          ),
        ),
      );
    }).pipe(
      provideDeterministicTestRuntime,
      Effect.provide(
        IdAllocator.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
});

const AGENT_TASK_ID = "a2995bfced8019363";

/** Claude's recorded run up to the agent's finished notice, with its process left alive. */
const readFinishedAgentTranscript = Effect.gen(function* () {
  const recorded = yield* readProviderReplayTranscript(
    new URL(`./fixtures/${SCENARIO}/claude_transcript.ndjson`, import.meta.url),
  ).pipe(Effect.provide(NodeServices.layer));
  const finished = recorded.entries.findIndex((entry) => {
    const frame = (entry.type === "emit_inbound" ? entry.frame : {}) as Record<string, unknown>;
    return frame.subtype === "task_notification" && frame.task_id === AGENT_TASK_ID;
  });
  assert.isAtLeast(finished, 0, "transcript shape changed");
  return yield* ClaudeOrchestratorReplayHarness.decodeTranscript(
    materializeReplayTranscriptRuntimeInstructions(
      {
        ...recorded,
        entries: [
          ...recorded.entries.slice(0, finished + 1),
          // Never sent, so the replayed process neither continues nor exits.
          {
            type: "expect_outbound",
            label: "keeps-the-process-alive",
            frame: { type: "query.open", options: {} },
          },
        ],
      },
      {
        driver: ProviderDriverKind.make("claudeAgent"),
        model: CLAUDE_MODEL_SELECTION.model,
      },
    ),
  );
});

/**
 * Holds ProviderContinuationService at the first thing it does for a request, before its dispatch
 * reaches a thread lock. Only that service reads exactly these records.
 */
const holdFollowUp =
  (
    reached: Deferred.Deferred<void>,
    release: Deferred.Deferred<void>,
    queueChecked: Deferred.Deferred<void>,
  ) =>
  (store: ProjectionStore.ProjectionStoreV2Shape): ProjectionStore.ProjectionStoreV2Shape => {
    let queueChecks = 0;
    return {
      ...store,
      // Call 1 runs during the initial message dispatch; call 2 is the root checkpoint's run-update
      // reaction, which is the final command-lock step before the thread is idle.
      canStartQueuedRun: (threadId) =>
        store.canStartQueuedRun(threadId).pipe(
          Effect.tap(() => {
            queueChecks += 1;
            return queueChecks >= 2 ? Deferred.succeed(queueChecked, undefined) : Effect.void;
          }),
        ),
      getThreadRecords: (threadId, fields, filter) =>
        Effect.gen(function* () {
          if (fields.join() === "messages,runs,providerTurns") {
            yield* Deferred.succeed(reached, undefined);
            yield* Deferred.await(release);
          }
          return yield* store.getThreadRecords(threadId, fields, filter);
        }),
    };
  };

/** Completes `held` once a command is waiting for a pause to end. */
const reportHeldCommand =
  (held: Deferred.Deferred<void>) =>
  (
    executor: ThreadCommandExecutor.ThreadCommandExecutor["Service"],
  ): ThreadCommandExecutor.ThreadCommandExecutor["Service"] => ({
    ...executor,
    withLock: (key, effect) =>
      Effect.gen(function* () {
        // Starting at once runs the command up to its first wait, which a pause is.
        const command = yield* executor
          .withLock(key, effect)
          .pipe(Effect.forkChild({ startImmediately: true }));
        if (yield* executor.pauseHeldWork) yield* Deferred.succeed(held, undefined);
        return yield* Fiber.join(command);
      }),
  });

describe("automatic restart while an agent's follow-up is not yet saved", () => {
  // The invariant: a restart is refused, or the follow-up still happens after it.
  it.effect.each([
    ["reaches the command lock during the pause", true],
    ["has not reached the command lock at confirmation", false],
  ] as const)("keeps an agent's follow-up that %s", ([, arrivesDuringPause]) =>
    Effect.gen(function* () {
      const transcript = yield* readFinishedAgentTranscript;
      const workspace = yield* checkpointWorkspace(SCENARIO);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* Effect.acquireRelease(
        fs.makeTempDirectory({ prefix: "t3-update-idle-follow-up-" }),
        (directory) => fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie),
      );
      const databaseAt = (file: string) =>
        SqlitePersistence.layerFromPath(path.join(tempDir, file)).pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
      const materialized = yield* materializeFixtureInput({
        scenario: SCENARIO,
        fixtureInput: {
          steps: [{ type: "message", text: CLAUDE_BACKGROUND_SUBAGENT_AFTER_ROOT_PROMPT }],
        },
        driver: ProviderDriverKind.make("claudeAgent"),
        modelSelection: CLAUDE_MODEL_SELECTION,
      });
      const threadId = materialized.projectionThreadIds[0];
      if (threadId === undefined) {
        return yield* Effect.die("update idle scenario has no projection thread");
      }
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const rootRunId = idAllocator.derive.run({ threadId, ordinal: 1 });
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const queueChecked = yield* Deferred.make<void>();
      const commandHeld = yield* Deferred.make<void>();
      const layerCommandExecutor = Layer.effect(
        ThreadCommandExecutor.ThreadCommandExecutor,
        ThreadCommandExecutor.make.pipe(Effect.map(reportHeldCommand(commandHeld))),
      );
      const { harness } = makeClaudeRestartReplayHarness(transcript);
      const scenario = {
        name: `${SCENARIO}:update-idle-follow-up`,
        transcript,
        commands: materialized.commands,
        projectionThreadIds: materialized.projectionThreadIds,
        runtimePolicyOverride: { cwd: workspace },
      };
      const layerDatabase = databaseAt("state.sqlite");
      const snapshot = path.join(tempDir, "restart-state.sqlite");

      const restarted = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
        const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const advance = (steps: ReadonlyArray<OrchestratorV2ScenarioStep>) =>
          runOrchestratorV2Scenario({ ...scenario, steps });
        const projection = orchestrator.getThreadProjection(threadId);

        yield* advance([
          ...materialized.steps.filter((step) => step.type === "dispatch"),
          { type: "await_run_status", threadId, runId: rootRunId, status: "completed" },
        ]);
        yield* Deferred.await(reached);
        // Wait for both the owed-wake roster and the ended subagent from the task notification to
        // save; the owed wake stays on pendingBackgroundTasks until the follow-up run starts.
        yield* orchestrator
          .streamStoredEventsFrom({ threadId, eventType: "provider-thread.updated" })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "provider-thread.updated" &&
                (stored.event.payload.pendingBackgroundTasks ?? []).some(
                  (task) => task.taskId === AGENT_TASK_ID && task.kind === "background_task",
                ),
            ),
            Stream.take(1),
            Stream.runDrain,
          );
        yield* orchestrator
          .streamStoredEventsFrom({ threadId, eventType: "subagent.updated" })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "subagent.updated" &&
                stored.event.payload.status === "completed",
            ),
            Stream.take(1),
            Stream.runDrain,
          );
        // The daemon can already own the root checkpoint when drain finds nothing to claim.
        yield* outbox.awaitSettled(`effect:checkpoint.capture:${rootRunId}`);
        // Join the separate run-update reaction before probing the pause.
        yield* Deferred.await(queueChecked);
        yield* executor.withLock(threadId, Effect.void);
        const saved = yield* projection;
        assert.deepEqual(
          saved.runs.map((run) => run.status),
          ["completed"],
        );
        assert.deepEqual(
          saved.subagents.map((agent) => agent.status),
          ["completed"],
        );

        // No command is mid-flight, so a refusal below can only come from what counts as busy.
        const idle = yield* executor.tryPause;
        assert.isTrue(Option.isSome(idle));
        if (Option.isSome(idle)) yield* idle.value;

        const token = yield* safety.prepare;
        if (arrivesDuringPause) {
          assert.isNotNull(token, "without the queue the idle executor must grant a pause");
          assert.isFalse(yield* executor.pauseHeldWork);
          yield* Deferred.succeed(release, undefined);
          // The real dispatch is now waiting at the real lock.
          yield* Deferred.await(commandHeld);
          assert.lengthOf(
            (yield* projection).runs,
            1,
            "the follow-up is still waiting to dispatch",
          );
        }
        const allowed = token !== null && (yield* safety.confirm(token));
        if (arrivesDuringPause) {
          assert.isFalse(allowed, "a follow-up waiting on the lock refuses the restart");
        } else {
          assert.isFalse(
            yield* executor.pauseHeldWork,
            "nothing reached the lock, so the held follow-up is all that is outstanding",
          );
        }

        if (allowed) {
          // What is on disk when the backend stops; the held request only ever lived in memory.
          const sql = yield* SqlClient.SqlClient;
          yield* sql`VACUUM INTO ${snapshot}`;
          return true;
        }
        if (token !== null) yield* safety.cancel(token);
        yield* Deferred.succeed(release, undefined);
        // The stored events replay from the start: the root run's, then the follow-up's.
        yield* orchestrator
          .streamStoredEventsFrom({ threadId, eventType: "run.created" })
          .pipe(Stream.take(2), Stream.runDrain);
        return false;
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            ProviderReplayHarness.layerWithRegistry(
              scenario,
              harness.makeProviderAdapterRegistryLayer(transcript),
              {
                databaseLayer: layerDatabase,
                commandExecutorLayer: layerCommandExecutor,
                wrapProjectionStore: holdFollowUp(reached, release, queueChecked),
              },
            ),
            // The same executor as the replay runtime: one pause and one command lock.
            DesktopUpdateSafety.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  // The control leaves the owed-wake roster and queue out, so the command lock
                  // alone has to refuse it.
                  (arrivesDuringPause
                    ? Layer.effect(
                        ProjectionStore.ProjectionStoreV2,
                        Effect.map(ProjectionStore.ProjectionStoreV2, (store) => ({
                          ...store,
                          hasUpdateBlockingWork: Effect.succeed(false),
                        })),
                      ).pipe(Layer.provide(ProjectionStore.layer))
                    : ProjectionStore.layer
                  ).pipe(Layer.provide(layerDatabase), Layer.provide(NodeCrypto.layerDigest)),
                  layerCommandExecutor,
                  arrivesDuringPause ? Layer.empty : ProviderContinuationRequests.layer,
                  AppActionApprovalState.layer,
                  NodeCrypto.layer,
                ),
              ),
            ),
            layerCommandExecutor,
            layerDatabase,
          ),
        ),
        Effect.scoped,
      );
      if (!restarted) return;

      const snapshotDatabase = databaseAt("restart-state.sqlite");
      const recovered = yield* Effect.gen(function* () {
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* worker.drain();
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        return yield* orchestrator.getThreadProjection(threadId);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerProviderReplay(scenario, harness, {
            databaseLayer: snapshotDatabase,
            recoverOnStartup: true,
          }),
        ),
        Effect.scoped,
      );
      assert.deepEqual(
        recovered.subagents.map((agent) => agent.status),
        ["completed"],
        "the agent's result survived the restart",
      );
      assert.lengthOf(
        recovered.runs,
        2,
        "the restart was allowed and the saved result lost its follow-up",
      );
    }).pipe(
      provideDeterministicTestRuntime,
      Effect.provide(
        IdAllocator.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
});
