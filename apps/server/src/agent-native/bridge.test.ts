import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpServer from "effect/ai/McpServer";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";
import { createRootRuntime } from "@agent-native/runtime/root";
import { bindNativeRequest, NativeHost } from "./toolkit.ts";
import { createAuthenticatedBridge, createProviderSource } from "./bridge.ts";

const threadLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
  getThreadShell: () => Effect.die("Unexpected thread lookup while registering tools"),
} as unknown as ThreadManagementService.ThreadManagementService["Service"]);

it.effect("rechecks the real provider bearer and current run with explicit host authority", () =>
  Effect.gen(function* () {
    const registry = yield* McpSessionRegistry.__testing.make({ now: () => 1000 }).pipe(
      Effect.provideService(
        HttpServer.HttpServer,
        HttpServer.HttpServer.of({
          address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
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
    const token = issued.config.authorizationHeader.slice(7);
    let run: string | null = "run-1";
    const projections = {
      getThreadShell: () => Effect.succeed(run ? { activeRunId: run } : null),
    } as unknown as Pick<ProjectionStoreV2Shape, "getThreadShell">;
    let target = "app";
    const source = createProviderSource(registry, projections, {
      async contextFor(session, runId) {
        return {
          status: "ok",
          value: {
            connection: { authority: "https://example.com", workspaceId: "w", kind: "hosted" },
            identity: {
              authority: "https://example.com",
              workspaceId: "w",
              principalId: "p",
              epoch: "e",
              revocation: "r",
            },
            ...session,
            runId,
            target,
            generation: "g",
          },
        };
      },
      subscribe() {
        return () => {};
      },
    });
    expect((yield* Effect.promise(() => source.resolve(token))).status).toBe("ok");
    expect((yield* Effect.promise(() => source.resolve("forged"))).status).toBe("unauthenticated");
    run = null;
    expect((yield* Effect.promise(() => source.resolve(token))).status).toBe("revoked");
    run = "run-2";
    const result = yield* Effect.promise(() => source.resolve(token));
    expect(result.status === "ok" && result.value.runId).toBe("run-2");
    const runtime = createRootRuntime({
      source,
      declarations: {
        read: async () => ({ status: "ok", value: [{ id: "app", uses: ["native.test"] }] }),
      },
    });
    let calls = 0;
    const handlers = {
      "native.test": async () => {
        calls++;
        return "done";
      },
    };
    const bridge = createAuthenticatedBridge(runtime, handlers);
    const client = bindNativeRequest(false, bridge, token);
    expect((yield* Effect.promise(() => client.request("native.test"))).status).toBe(
      "unauthenticated",
    );
    const request = bindNativeRequest(true, bridge, token);
    expect((yield* Effect.promise(() => request.request("missing"))).status).toBe("unavailable");
    const approval = yield* Effect.promise(() => request.request("native.test"));
    expect(approval.status).toBe("ok");
    if (approval.status !== "ok") return;
    expect(runtime.approvals.list()[0]?.id).toBe(approval.value.id);
    runtime.approvals.decide(approval.value.id, true);
    target = "other";
    expect(
      (yield* Effect.promise(() => request.execute("native.test", approval.value.id, {}))).status,
    ).not.toBe("ok");
    expect(calls).toBe(0);
    target = "app";
    const second = yield* Effect.promise(() => request.request("native.test"));
    if (second.status !== "ok") throw new Error("approval unavailable");
    runtime.approvals.decide(second.value.id, true);
    run = "run-3";
    expect(
      (yield* Effect.promise(() => request.execute("native.test", second.value.id, {}))).status,
    ).toBe("denied");
    expect(calls).toBe(0);
    run = "run-2";
    const third = yield* Effect.promise(() => request.request("native.test"));
    if (third.status !== "ok") throw new Error("approval unavailable");
    runtime.approvals.decide(third.value.id, true);
    expect(
      (yield* Effect.promise(() => request.execute("native.test", third.value.id, {}))).status,
    ).toBe("ok");
    expect(calls).toBe(1);
    expect(
      (yield* Effect.promise(() =>
        bindNativeRequest(true, bridge, "forged").request("native.test"),
      )).status,
    ).toBe("unauthenticated");
    runtime.shutdown();
    yield* registry.revokeThread(ThreadId.make("thread"));
    expect((yield* Effect.promise(() => source.resolve(token))).status).toBe("unauthenticated");
    expect(
      (yield* Effect.promise(() => createProviderSource(registry, projections).resolve(token)))
        .status,
    ).toBe("unavailable");
  }),
);

it.effect("omits native tools without a host", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      expect(server.tools.map(({ tool }) => tool.name)).toEqual([]);
    }).pipe(
      Effect.provide(
        McpHttpServer.layerNativeToolkit.pipe(
          Layer.provide(threadLayer),
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        ),
      ),
    ),
  ),
);

it.effect("registers native tools when a host is injected", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      expect(server.tools.map(({ tool }) => tool.name).toSorted()).toEqual([
        "t3_native_approval_request",
        "t3_native_execute",
      ]);
    }).pipe(
      Effect.provide(
        McpHttpServer.layerNativeToolkit.pipe(
          Layer.provide(threadLayer),
          Layer.provide(
            Layer.succeed(NativeHost, {
              request: async () => ({ status: "unavailable" }),
              execute: async () => ({ status: "unavailable" }),
            }),
          ),
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        ),
      ),
    ),
  ),
);
