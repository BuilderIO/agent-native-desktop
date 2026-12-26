import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  NodeId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as DateTime from "effect/DateTime";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makePiAdapter } from "../../packages/provider-pi/src/server/adapter.ts";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeFS from "node:fs";
import { RunLeaseBroker } from "./broker.ts";
import { startGateway } from "./transport.ts";

const layer = Layer.mergeAll(
  NodeServices.layer,
  IdAllocator.layer,
  McpProviderSessions.layer,
  TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
);
it.live("real T3 Pi adapter reaches synthetic gateway", () =>
  Effect.gen(function* () {
    const requests: any[] = [];
    const server = NodeHttp.createServer(async (req, res) => {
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
    if (process.env.T3_PROOF_PORT_FILE)
      NodeFS.writeFileSync(process.env.T3_PROOF_PORT_FILE, String(address.port));
    const locator = process.env.T3_PROOF_LOCATOR;
    if (!locator) throw new Error("Missing isolated locator path");
    const context = {
      authority: "https://fixture.test",
      workspaceId: "workspace-proof",
      accountId: "fixture",
      accountEpoch: "1",
      sessionId: "session-proof",
      runId: "run:proof",
      target: "builder",
      revocation: "1",
    };
    const broker = new RunLeaseBroker({ current: () => context, subscribe: () => () => {} });
    const gateway = yield* Effect.acquireRelease(
      Effect.promise(() =>
        startGateway(locator, broker, {
          resolve: async (auth) => (auth === "Bearer session-fixture" ? context : null),
          forward: async (_context, body, signal) =>
            fetch(`http://127.0.0.1:${address.port}/messages`, {
              method: "POST",
              body: Buffer.from(body),
              signal,
            }),
        }),
      ),
      (value) => Effect.promise(() => value.close()),
    );
    assert.isTrue(gateway.origin.startsWith("http://127.0.0.1:"));
    if (process.env.T3_PROOF_BROKER_PORT_FILE)
      NodeFS.writeFileSync(process.env.T3_PROOF_BROKER_PORT_FILE, new URL(gateway.origin).port);
    const pi = process.env.T3_PROOF_PI_BINARY;
    if (!pi) throw new Error("Missing proof Pi binary");
    const instanceId = ProviderInstanceId.make("pi");
    const selection = { instanceId, model: "builder-proof/fixture" };
    const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
      runtimeMode: "full-access",
      interactionMode: "default",
      cwd: null,
    });
    const adapter = yield* makePiAdapter({
      instanceId,
      settings: {
        enabled: true,
        binaryPath: pi,
        launchArgs: `--extension ${NodePath.resolve("agent-native/gateway/provider.ts")}`,
        customModels: [],
      },
      environment: { ...process.env, AN_BUILDER_CONFIG: locator },
    });
    const threadId = ThreadId.make("thread-proof");
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    yield* sessions.set({
      environmentId: EnvironmentId.make("environment-proof"),
      threadId,
      providerSessionId: "session-proof",
      providerInstanceId: instanceId,
      endpoint: "http://127.0.0.1:1/mcp",
      authorizationHeader: "Bearer session-fixture",
      browserToolsAvailable: false,
    });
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
