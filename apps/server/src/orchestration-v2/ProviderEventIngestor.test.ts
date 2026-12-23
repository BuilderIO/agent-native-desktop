import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { makeDynamicToolItem } from "../../testkit/PersistenceFixtures.ts";

const threadId = ThreadId.make("thread:ingest-plan");
const instanceId = ProviderInstanceId.make("acp");
const originRunId = RunId.make("run:ingest-plan:origin");
const messageId = MessageId.make("message:ingest-text");
const laterRunId = RunId.make("run:ingest-plan:later");

const plan: OrchestrationV2PlanArtifact = {
  id: PlanId.make("plan:ingest-plan"),
  threadId,
  runId: originRunId,
  nodeId: NodeId.make("node:ingest-plan"),
  status: "active",
  kind: "todo_list",
  steps: [{ id: "1", text: "Count to three", status: "running" }],
};

const layer = (() => {
  const database = SqlitePersistence.layerMemory;
  const stores = Layer.merge(
    EventStore.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
  ).pipe(Layer.provide(database));
  const git = GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ingest-plan-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return ProviderEventIngestor.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        stores,
        EventSink.layer.pipe(Layer.provide(Layer.mergeAll(stores, database))),
        IdAllocator.layer,
        ThreadCommandExecutor.layer,
        ProviderInstanceRegistry.layerEmpty,
      ).pipe(Layer.provideMerge(git)),
    ),
  );
})();

const reportedBy = (runId: RunId) =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const [event] = yield* ingestor.normalize({
      providerSessionId: ProviderSessionId.make("provider-session:ingest-plan"),
      providerInstanceId: instanceId,
      threadId,
      runId,
      event: { type: "plan.updated", driver: ProviderDriverKind.make("acp"), plan },
    });
    assert(event?.type === "plan.updated" && event.payload.kind === "todo_list");
    assert.equal(event.payload.runId, originRunId);
    return event.payload.reportedByRunId;
  });

const createThread = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* eventSink.write({
    events: [
      {
        id: yield* idAllocator.allocate.event({ threadId }),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:ingest-plan"),
          title: "Plan",
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          branchPullRequest: null,
          activeOrderKey: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      },
    ],
  });
});

describe("ProviderEventIngestor plan updates", () => {
  it.effect("records the run that reported each todo list update", () =>
    Effect.gen(function* () {
      yield* createThread;
      assert.equal(yield* reportedBy(laterRunId), laterRunId);
      assert.equal(yield* reportedBy(originRunId), originRunId);
    }).pipe(Effect.provide(layer)),
  );
});

const storedItem = Effect.fnUntraced(function* (turnItem: OrchestrationV2TurnItem) {
  const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
  const [event] = yield* ingestor.normalize({
    providerSessionId: ProviderSessionId.make("provider-session:ingest-tool"),
    providerInstanceId: instanceId,
    threadId,
    runId: originRunId,
    event: { type: "turn_item.updated", driver: ProviderDriverKind.make("acp"), turnItem },
  });
  assert(event?.type === "turn-item.updated");
  return event.payload;
});

describe("ProviderEventIngestor stored text", () => {
  it.effect("shortens only long tool text, never the conversation", () =>
    Effect.gen(function* () {
      yield* createThread;
      const long = `start ${"x".repeat(200_000)} end`;
      const tool = makeDynamicToolItem(
        threadId,
        TurnItemId.make("turn-item:ingest-tool"),
        yield* DateTime.now,
        { output: long },
      );
      const stored = yield* storedItem(tool);
      assert(stored.type === "dynamic_tool");
      assert.match(String(stored.output), /^start x[^]*characters removed[^]*x end$/);
      assert.isBelow(String(stored.output).length, 140_000);

      const { toolName: _toolName, input: _input, output: _output, ...base } = tool;
      const kept: ReadonlyArray<OrchestrationV2TurnItem> = [
        { ...base, type: "assistant_message", messageId, text: long, streaming: false },
        {
          ...base,
          type: "user_message",
          createdBy: "user",
          creationSource: "web",
          messageId,
          inputIntent: "turn_start",
          text: long,
          attachments: [],
        },
        { ...base, type: "reasoning", text: long, streaming: false },
        { ...base, type: "compaction", driver: null, summary: long },
        { ...base, type: "file_change", fileName: "a.ts", diffStr: "x".repeat(30_000) },
      ];
      for (const item of kept) assert.deepEqual(yield* storedItem(item), item);
    }).pipe(Effect.provide(layer)),
  );

  it.effect.each(["completed", "failed", "cancelled", "interrupted"] as const)(
    "keeps an open app call's input whole and shortens it once %s",
    (status) =>
      Effect.gen(function* () {
        yield* createThread;
        const long = "x".repeat(200_000);
        const call = makeDynamicToolItem(
          threadId,
          TurnItemId.make("turn-item:ingest-app-call"),
          yield* DateTime.now,
          {
            toolName: "mcp__t3-code__agent_native_app_call",
            status: "running",
            input: { arguments: { body: long } },
            output: long,
          },
        );
        const open = yield* storedItem(call);
        assert(open.type === "dynamic_tool");
        assert.deepEqual(open.input, call.input);
        assert.isBelow(String(open.output).length, 140_000);

        const otherTool = yield* storedItem({ ...call, toolName: "mcp__other__tool" });
        assert(otherTool.type === "dynamic_tool");
        assert.isBelow(JSON.stringify(otherTool.input).length, 140_000);

        const ended = yield* storedItem({ ...call, status });
        assert(ended.type === "dynamic_tool");
        assert.isBelow(JSON.stringify(ended.input).length, 140_000);
        assert.isBelow(String(ended.output).length, 140_000);
      }).pipe(Effect.provide(layer)),
  );
});
