import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  NodeId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as DateTime from "effect/DateTime";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makePiAdapterV2 } from "../../packages/provider-pi/src/server/adapter.ts";
import { createServer } from "node:http";
import { resolve } from "node:path";

const layer = Layer.mergeAll(
  NodeServices.layer,
  IdAllocator.layer,
  McpProviderSessions.layer,
  TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
);
it.effect("real T3 Pi adapter reaches synthetic gateway", () =>
  Effect.gen(function* () {
    const requests: any[] = [];
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push(JSON.parse(body));
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.end(
        '{"type":"text-delta","text":"t3 gateway proof"}\n{"type":"usage","inputTokens":10,"outputTokens":3}\n{"type":"stop","reason":"end_turn"}\n',
      );
    });
    yield* Effect.acquireRelease(
      Effect.promise(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", r))),
      () =>
        Effect.promise(
          () =>
            new Promise<void>((r) => {
              server.close(() => r());
              server.closeAllConnections();
            }),
        ),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No loopback address");
    const pi = process.env.T3_PROOF_PI_BINARY;
    if (!pi) throw new Error("Missing proof Pi binary");
    const instanceId = ProviderInstanceId.make("pi");
    const selection = { instanceId, model: "builder-proof/fixture" };
    const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
      runtimeMode: "full-access",
      interactionMode: "default",
      cwd: null,
    });
    const adapter = yield* makePiAdapterV2({
      instanceId,
      settings: {
        enabled: true,
        binaryPath: pi,
        launchArgs: `--extension ${resolve("agent-native/gateway/provider.ts")}`,
        customModels: [],
      },
      environment: { ...process.env, T3_PROOF_GATEWAY_URL: `http://127.0.0.1:${address.port}/` },
    });
    const threadId = ThreadId.make("thread-proof");
    const runtime = yield* adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make("session-proof"),
      modelSelection: selection,
      runtimePolicy,
    });
    const events = yield* Queue.unbounded<any>();
    yield* runtime.events.pipe(
      Stream.runForEach((e) => Queue.offer(events, e)),
      Effect.forkScoped,
    );
    console.log("opened adapter session");
    const providerThread = yield* runtime.ensureThread({
      threadId,
      modelSelection: selection,
      runtimePolicy,
    });
    console.log("ensured thread");
    const now = yield* DateTime.now;
    const appThread: any = {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: "project:fixture:pi",
      title: "Proof",
      providerInstanceId: instanceId,
      modelSelection: selection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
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
    };
    const runId = RunId.make("run:proof");
    yield* runtime.startTurn({
      appThread,
      threadId,
      runId,
      runOrdinal: 1,
      providerTurnOrdinal: 1,
      attemptId: RunAttemptId.make("attempt:proof"),
      rootNodeId: NodeId.make("node:proof"),
      providerThread,
      message: {
        messageId: "message:proof" as never,
        text: "Hello",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      },
      modelSelection: selection,
      runtimePolicy,
    });
    console.log("started turn");
    const observed: any[] = [];
    let terminal: any;
    while (!terminal) {
      const e = yield* Queue.take(events);
      observed.push(e);
      console.log("T3 event", e.type);
      if (e.type === "turn.terminal") terminal = e;
    }
    assert.equal(terminal.status, "completed", JSON.stringify(observed));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].model, "fixture");
    assert.include(JSON.stringify(observed), "t3 gateway proof");
  }).pipe(Effect.scoped, Effect.provide(layer), Effect.timeout("25 seconds")),
);
