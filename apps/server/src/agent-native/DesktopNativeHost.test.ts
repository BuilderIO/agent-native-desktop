import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { createRpcEndpoint } from "@agent-native/runtime/duplex";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";
import { makeDesktopNativeBridge } from "./DesktopNativeHost.ts";

const makeRegistry = Effect.gen(function* () {
  const registry = yield* McpSessionRegistry.__testing.make({ now: () => 1000 }).pipe(
    Effect.provideService(
      HttpServer.HttpServer,
      HttpServer.HttpServer.of({
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43124),
        serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
      }),
    ),
    Effect.provideService(
      ServerEnvironment.ServerEnvironment,
      ServerEnvironment.ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("env")),
        getDescriptor: Effect.die("unused"),
      }),
    ),
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const issued = yield* registry.issue({
    threadId: ThreadId.make("thread"),
    providerInstanceId: ProviderInstanceId.make("codex"),
  });
  return { registry, bearer: issued.config.authorizationHeader.slice("Bearer ".length) };
});

const context = {
  connection: { authority: "https://example.test", workspaceId: "workspace", kind: "hosted" },
  identity: {
    authority: "https://example.test",
    workspaceId: "workspace",
    principalId: "principal",
    epoch: "epoch",
    revocation: "revocation",
  },
  environmentId: "env",
  sessionId: "provider-session",
  threadId: "thread",
  runId: "run-1",
  target: "app-from-host",
  generation: "generation",
} as const;

it.effect("derives native authority from the registered bearer and forwards only host scope", () =>
  Effect.gen(function* () {
    const { registry, bearer } = yield* makeRegistry;
    let currentRun = "run-1";
    const projections = {
      getThreadShell: () => Effect.succeed({ activeRunId: currentRun }),
    } as unknown as Pick<ProjectionStore.ProjectionStoreV2Shape, "getThreadShell">;
    const calls: Array<{ method: string; args: Record<string, unknown> }> = [];
    let endpoint!: ReturnType<typeof createRpcEndpoint>;
    endpoint = createRpcEndpoint({
      write(line) {
        const request = JSON.parse(line) as {
          id: string;
          method: string;
          args: Record<string, unknown>;
        };
        calls.push(request);
        let value: unknown;
        if (request.method === "resolve") {
          value = {
            status: "ok",
            value: {
              invocationId: "invocation-1",
              context: {
                ...context,
                sessionId: String(request.args.sessionId),
                runId: String(request.args.runId),
              },
            },
          };
        } else {
          value = { status: "ok", value: { id: "approval" } };
        }
        endpoint.receive(JSON.stringify({ kind: "result", id: request.id, value }) + "\n");
      },
    });
    const bridge = makeDesktopNativeBridge({ registry, projections, endpoint });
    const result = yield* Effect.promise(() =>
      bridge.execute(bearer, "native.read", "approval", {
        target: "forged-target",
        origin: "forged-origin",
      }),
    );
    expect(result.status).toBe("ok");
    const resolves = calls.filter((call) => call.method === "resolve");
    expect(resolves).toHaveLength(2);
    expect(resolves[0]?.args).toEqual({
      environmentId: "env",
      sessionId: expect.any(String),
      threadId: "thread",
      runId: "run-1",
    });
    expect(calls.find((call) => call.method === "execute")?.args).toEqual({
      invocationId: "invocation-1",
      capability: "native.read",
      approvalId: "approval",
      input: { target: "forged-target", origin: "forged-origin" },
    });
    expect(currentRun).toBe("run-1");
  }),
);

it.effect("rejects unknown bearers and revokes a result when the active run changes", () =>
  Effect.gen(function* () {
    const { registry, bearer } = yield* makeRegistry;
    let currentRun = "run-1";
    const projections = {
      getThreadShell: () => Effect.succeed({ activeRunId: currentRun }),
    } as unknown as Pick<ProjectionStore.ProjectionStoreV2Shape, "getThreadShell">;
    const calls: Array<{ method: string; args: Record<string, unknown> }> = [];
    let endpoint!: ReturnType<typeof createRpcEndpoint>;
    endpoint = createRpcEndpoint({
      write(line) {
        const request = JSON.parse(line) as {
          id: string;
          method: string;
          args: Record<string, unknown>;
        };
        calls.push(request);
        let value: unknown;
        if (request.method === "resolve") {
          value = {
            status: "ok",
            value: {
              invocationId: "invocation-1",
              context: {
                ...context,
                sessionId: String(request.args.sessionId),
                runId: String(request.args.runId),
              },
            },
          };
        } else if (request.method === "request") {
          currentRun = "run-2";
          value = { status: "ok", value: { id: "approval" } };
        } else {
          value = { status: "ok" };
        }
        endpoint.receive(JSON.stringify({ kind: "result", id: request.id, value }) + "\n");
      },
    });
    const bridge = makeDesktopNativeBridge({ registry, projections, endpoint });
    const forged = yield* Effect.promise(() =>
      bridge.request("not-a-provider-token", "native.read"),
    );
    expect(forged.status).toBe("unauthenticated");
    expect(calls).toHaveLength(0);
    const result = yield* Effect.promise(() => bridge.request(bearer, "native.read"));
    expect(result.status).toBe("revoked");
    expect(calls.map((call) => call.method)).toEqual(["resolve", "request", "resolve", "revoke"]);
    expect(calls.at(-1)?.args).toEqual({ invocationId: "invocation-1" });
  }),
);

it.effect("a real registry revoke interrupts a parent execution without another request", () =>
  Effect.gen(function* () {
    const { registry, bearer } = yield* makeRegistry;
    const projections = {
      getThreadShell: () => Effect.succeed({ activeRunId: "run-1" }),
    } as unknown as Pick<ProjectionStore.ProjectionStoreV2Shape, "getThreadShell">;
    let serverEndpoint!: ReturnType<typeof createRpcEndpoint>;
    let parentEndpoint!: ReturnType<typeof createRpcEndpoint>;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    let cancelBrokerWork: (() => void) | undefined;
    let brokerWorkCompleted = false;
    const requestLog: string[] = [];
    serverEndpoint = createRpcEndpoint({
      write(line) {
        queueMicrotask(() => parentEndpoint.receive(line));
      },
    });
    parentEndpoint = createRpcEndpoint({
      write(line) {
        queueMicrotask(() => serverEndpoint.receive(line));
      },
      async handle(method, rawArgs) {
        const args = rawArgs as Record<string, unknown>;
        requestLog.push(method);
        if (method === "resolve") {
          return {
            status: "ok",
            value: {
              invocationId: "stable-invocation",
              context: {
                ...context,
                sessionId: String(args.sessionId),
                runId: String(args.runId),
              },
            },
          };
        }
        if (method === "execute") {
          markStarted();
          return new Promise((resolve) => {
            cancelBrokerWork = () => {
              brokerWorkCompleted = true;
              resolve({ status: "revoked" });
            };
          });
        }
        if (method === "revoke") {
          cancelBrokerWork?.();
          return { status: "ok" };
        }
        return { status: "unavailable" };
      },
    });
    const bridge = makeDesktopNativeBridge({ registry, projections, endpoint: serverEndpoint });
    const execution = bridge.execute(bearer, "native.write", "approval", { value: 1 });
    yield* Effect.promise(() => started);

    const threadId = ThreadId.make("thread");
    yield* registry.revokeThread(threadId);
    const result = yield* Effect.promise(() => execution);
    expect(result.status).toBe("revoked");
    expect(brokerWorkCompleted).toBe(true);
    expect(requestLog).toContain("revoke");
    expect(requestLog).toEqual(expect.arrayContaining(["resolve", "execute", "revoke"]));
  }),
);
