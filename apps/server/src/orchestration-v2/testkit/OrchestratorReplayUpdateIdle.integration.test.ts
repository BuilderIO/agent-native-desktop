import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, type ProviderReplayEntry } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { makeProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import { readProviderReplayTranscript } from "@t3tools/provider-testing/replayTranscript";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";

import * as AppActionApprovalState from "../../agentNativeApps/AppActionApprovalState.ts";
import * as DesktopUpdateSafety from "../../desktopUpdate/DesktopUpdateSafety.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import {
  claudeBackgroundWakeResultLabel,
  ClaudeOrchestratorReplayHarness,
} from "../Adapters/ClaudeAdapterV2.testkit.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as ThreadCommandExecutor from "../ThreadCommandExecutor.ts";
import { provideDeterministicTestRuntime } from "./DeterministicRuntime.ts";
import { CLAUDE_BACKGROUND_SUBAGENT_AFTER_ROOT_PROMPT } from "./fixtures/claude_background_subagent_after_root/input.ts";
import { CLAUDE_MODEL_SELECTION, materializeFixtureInput } from "./fixtures/shared.ts";
import {
  runOrchestratorV2Scenario,
  type OrchestratorV2ScenarioStep,
} from "./OrchestratorScenario.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { materializeReplayTranscriptRuntimeInstructions } from "./ReplayRuntimeInstructions.ts";

const SCENARIO = "claude_background_subagent_after_root";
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

describe("automatic restart around a Claude background agent", () => {
  it.effect("waits for an agent that outlives its turn, and for its follow-up turn", () =>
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
      // Its own command executor, so replay bookkeeping caught by the pause cannot refuse the
      // restart by itself. Only what the server records as busy decides.
      const layerSafety = DesktopUpdateSafety.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
            Layer.fresh(ThreadCommandExecutor.layer),
            AppActionApprovalState.layer,
            NodeCrypto.layer,
          ),
        ),
      );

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
              runContinuationWorker: true,
              replayGate: gate,
            }),
            layerSafety,
          ),
        ),
      );
    }).pipe(
      provideDeterministicTestRuntime,
      Effect.provide(
        Layer.merge(IdAllocator.layer, Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );
});
