// oxlint-disable effecttsgo/node-builtin-import -- The private inherited descriptors are the desktop/server trust boundary.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import { createRpcEndpoint } from "@agent-native/runtime/duplex";
import { snapshot, type CallerContext, type Result } from "@agent-native/runtime/core";
import type { ApprovalView } from "@agent-native/runtime/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ThreadIdSchema from "@t3tools/contracts";
import * as ServerConfig from "../config.ts";
import { AgentNativeApps } from "../agentNativeApps/AgentNativeApps.ts";
import { desktopNotes } from "../agentNativeApps/desktopNotes.ts";
import * as Digest from "effect/crypto/Digest";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Native from "./toolkit.ts";
import type { createAuthenticatedBridge } from "./bridge.ts";

type Bridge = ReturnType<typeof createAuthenticatedBridge>;
type Session = Readonly<{
  environmentId: string;
  sessionId: string;
  threadId: string;
  runId: string;
}>;
type Invocation = Readonly<{ invocationId: string; context: CallerContext }>;
type PendingCall = Readonly<{ context: CallerContext; controller: AbortController }>;

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const failureStatuses = new Set([
  "unavailable",
  "unauthenticated",
  "revoked",
  "denied",
  "undeclared",
  "expired",
  "invalid",
]);
const resultOf = <A>(value: unknown): Result<A> | undefined => {
  if (!record(value) || typeof value.status !== "string") return undefined;
  if (value.status === "ok" && "value" in value) return value as Result<A>;
  return failureStatuses.has(value.status) ? (value as Result<A>) : undefined;
};

/**
 * Connects an authenticated MCP provider credential to the desktop-owned broker.
 * The only caller/target context sent over IPC is obtained by the desktop after
 * the server has resolved the actual provider session and current active run.
 */
export function makeDesktopNativeBridge(input: {
  readonly registry: McpSessionRegistry.McpSessionRegistryShape;
  readonly projections: Pick<ProjectionStore.ProjectionStoreV2Shape, "getThreadShell">;
  readonly endpoint: ReturnType<typeof createRpcEndpoint>;
}) {
  const pendingCalls = new Set<PendingCall>();
  const resolveSession = async (bearer: string): Promise<Result<Session>> => {
    if (typeof bearer !== "string" || bearer.length === 0) return { status: "unauthenticated" };
    try {
      const scope = await Effect.runPromise(input.registry.resolve(bearer));
      if (!scope) return { status: "unauthenticated" };
      const threadId = scope.thread.threadId;
      const shell = await Effect.runPromise(
        input.projections.getThreadShell(ThreadIdSchema.ThreadId.make(threadId)),
      );
      const runId = shell?.activeRunId;
      if (!runId) return { status: "revoked" };
      return {
        status: "ok",
        value: {
          environmentId: scope.environmentId,
          sessionId: scope.thread.providerSessionId,
          threadId,
          runId,
        },
      };
    } catch {
      return { status: "unavailable" };
    }
  };

  const resolveInvocation = async (bearer: string): Promise<Result<Invocation>> => {
    const session = await resolveSession(bearer);
    if (session.status !== "ok") return session;
    try {
      const result = resultOf<Invocation>(await input.endpoint.call("resolve", session.value));
      if (result?.status !== "ok" || !record(result.value))
        return result ?? { status: "unavailable" };
      let context: CallerContext;
      try {
        context = snapshot(result.value.context as CallerContext);
      } catch {
        return { status: "unauthenticated" };
      }
      const value = { invocationId: result.value.invocationId, context };
      if (
        typeof value.invocationId !== "string" ||
        value.context.environmentId !== session.value.environmentId ||
        value.context.sessionId !== session.value.sessionId ||
        value.context.threadId !== session.value.threadId ||
        value.context.runId !== session.value.runId
      )
        return { status: "unauthenticated" };
      return { status: "ok", value };
    } catch {
      return { status: "unavailable" };
    }
  };

  const revoke = (invocationId: string) => {
    try {
      void input.endpoint.call("revoke", { invocationId }).catch(() => {});
    } catch {
      // A broken private pipe is already fail-closed; never log invocation data.
    }
  };

  const remainsCurrent = async (bearer: string, before: Invocation): Promise<boolean> => {
    const after = await resolveInvocation(bearer);
    if (
      after.status === "ok" &&
      after.value.invocationId === before.invocationId &&
      JSON.stringify(after.value.context) === JSON.stringify(before.context)
    )
      return true;
    revoke(before.invocationId);
    return false;
  };

  const call = async <A>(
    bearer: string,
    method: "request" | "execute",
    args: Record<string, unknown>,
  ): Promise<Result<A>> => {
    const invocation = await resolveInvocation(bearer);
    if (invocation.status !== "ok") return invocation;
    const pending: PendingCall = {
      context: invocation.value.context,
      controller: new AbortController(),
    };
    pendingCalls.add(pending);
    try {
      const raw = await input.endpoint.call(
        method,
        {
          invocationId: invocation.value.invocationId,
          ...args,
        },
        pending.controller.signal,
        method === "execute" && args.capability === "clips.record@1" ? 660000 : 60000,
      );
      if (!(await remainsCurrent(bearer, invocation.value))) return { status: "revoked" };
      return resultOf<A>(raw) ?? { status: "unavailable" };
    } catch {
      if (!(await remainsCurrent(bearer, invocation.value))) return { status: "revoked" };
      return { status: "unavailable" };
    } finally {
      pendingCalls.delete(pending);
    }
  };

  const unsubscribeRevocations = input.registry.subscribeRevocations?.(async (revocation) => {
    const affected = [...pendingCalls].filter(
      ({ context }) =>
        revocation.all === true ||
        (revocation.sessionId !== undefined && context.sessionId === revocation.sessionId) ||
        (revocation.threadId !== undefined && context.threadId === revocation.threadId),
    );
    for (const pending of affected) pending.controller.abort();
    try {
      await input.endpoint.call("revoke", revocation);
    } catch {
      // The registry has already revoked the credentials; a disconnected parent fails closed.
    }
  });
  input.endpoint.subscribe((event) => {
    if (record(event) && event.type === "closed") {
      for (const pending of pendingCalls) pending.controller.abort();
      unsubscribeRevocations?.();
    }
  });

  const bridge: Bridge = {
    request: (bearer, capability) => call<ApprovalView>(bearer, "request", { capability }),
    execute: (bearer, capability, approvalId, toolInput) =>
      call<unknown>(bearer, "execute", { capability, approvalId, input: toolInput }),
  };
  return bridge;
}

const makeLayer = Effect.gen(function* () {
  const configOption = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  if (Option.isNone(configOption)) return Layer.empty;
  const config = configOption.value;
  const inputFd = config.desktopNativeFd;
  const outputFd = config.desktopNativeControlFd;
  if (inputFd === undefined || outputFd === undefined) return Layer.empty;

  const registryOption = yield* Effect.serviceOption(McpSessionRegistry.McpSessionRegistry);
  const projectionOption = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
  if (Option.isNone(registryOption) || Option.isNone(projectionOption)) return Layer.empty;
  const registry = registryOption.value;
  const projections = projectionOption.value;
  const eventSink = yield* Effect.serviceOption(EventSink.EventSinkV2);
  const readable = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeNet.Socket({ fd: inputFd, readable: true, writable: false })),
    (socket) => Effect.sync(() => socket.destroy()),
  );
  const apps = yield* Effect.serviceOption(AgentNativeApps);
  const digest = yield* Effect.serviceOption(Digest.Digest);
  const runNotes = Effect.runPromiseWith(yield* Effect.context<never>());
  const endpoint = createRpcEndpoint({
    async handle(method, args, signal) {
      if (method !== "workspace.notes" || Option.isNone(apps) || Option.isNone(digest))
        return { status: "unavailable" };
      return runNotes(
        desktopNotes(apps.value, args).pipe(Effect.provideService(Digest.Digest, digest.value)),
        { signal },
      );
    },
    write(line) {
      const bytes = Buffer.from(line);
      let offset = 0;
      while (offset < bytes.length) offset += NodeFS.writeSync(outputFd, bytes, offset);
    },
  });
  readable.on("data", (chunk: Buffer) => endpoint.receive(chunk));
  readable.on("end", () => endpoint.close());
  readable.on("error", () => endpoint.close());
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      endpoint.close();
      try {
        NodeFS.closeSync(outputFd);
      } catch {
        // It may already have been closed by process shutdown.
      }
    }),
  );

  if (eventSink._tag === "Some") {
    // Start from the current high-water mark; revocation is a live hook, not a
    // replay of every historical run lifecycle event on server startup.
    const afterSequence = yield* eventSink.value.latestSequence();
    yield* eventSink.value.stream({ afterSequence, bounded: false }).pipe(
      Stream.runForEach((stored) => {
        const event = stored.event;
        let args: Record<string, string> | undefined;
        switch (event.type) {
          case "provider-session.attached":
          case "provider-session.updated":
            args = { sessionId: event.payload.id };
            break;
          case "provider-session.detached":
            args = { sessionId: event.payload.providerSessionId };
            break;
          case "run.created":
            args = { threadId: event.threadId };
            break;
          case "run.updated":
            if (
              ["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(
                event.payload.status,
              )
            )
              args = { threadId: event.threadId };
            break;
          case "thread.deleted":
          case "thread.settled":
          case "thread.unsettled":
          case "thread.provider-switched":
            args = { threadId: event.threadId };
            break;
        }
        if (args) {
          try {
            void endpoint.call("revoke", args).catch(() => {});
          } catch {
            endpoint.close();
          }
        }
        return Effect.void;
      }),
      Effect.ignoreCause,
      Effect.forkScoped,
    );
  }

  return Layer.succeed(
    Native.NativeHost,
    makeDesktopNativeBridge({ registry, projections, endpoint }),
  );
});

/** If either trusted inherited descriptor is missing, MCP omits the native toolkit. */
export const layer = Layer.unwrap(makeLayer);
