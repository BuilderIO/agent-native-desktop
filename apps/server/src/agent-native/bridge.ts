import * as Effect from "effect/Effect";
import type { McpSessionRegistryShape } from "../mcp/McpSessionRegistry.ts";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";
import type { CallerContext, Result, TrustedCallerSource } from "@agent-native/runtime/core";
import { ServerCallerSource } from "@agent-native/runtime/adapters";

export interface HostAuthority {
  contextFor(
    session: { environmentId: string; sessionId: string; threadId: string },
    runId: string,
  ): Promise<Result<CallerContext>>;
  subscribe(listener: (affected: (context: CallerContext) => boolean) => void): () => void;
}
/** Registry and projection are the live services captured by the server's Effect scope. */
export function createProviderSource(
  registry: McpSessionRegistryShape,
  projections: Pick<ProjectionStoreV2Shape, "getThreadShell">,
  host?: HostAuthority,
): TrustedCallerSource {
  if (!host) return new ServerCallerSource();
  return new ServerCallerSource({
    async resolveMcpSession(token) {
      const scope = await Effect.runPromise(registry.resolve(token));
      return (
        scope && {
          environmentId: scope.environmentId,
          sessionId: scope.thread.providerSessionId,
          threadId: scope.thread.threadId,
        }
      );
    },
    async activeRun(threadId) {
      const { ThreadId } = await import("@t3tools/contracts/baseSchemas");
      const shell = await Effect.runPromise(projections.getThreadShell(ThreadId.make(threadId)));
      return shell?.activeRunId ?? null;
    },
    contextFor: host.contextFor.bind(host),
    subscribe: host.subscribe.bind(host),
  });
}

/** Bind only within authenticated provider middleware. Capability handlers are host-owned. */
export function createAuthenticatedBridge(
  runtime: ReturnType<typeof import("@agent-native/runtime/root").createRootRuntime>,
  handlers: Readonly<
    Record<
      string,
      (context: CallerContext, signal: AbortSignal, input: unknown) => Promise<unknown>
    >
  >,
) {
  const capabilities = Object.freeze({ ...handlers });
  return {
    request: (bearer: string, capability: string) => {
      if (!Object.hasOwn(capabilities, capability))
        return Promise.resolve({ status: "unavailable" as const });
      return runtime.broker.request(bearer, capability);
    },
    execute: (bearer: string, capability: string, approvalId: string, input: unknown) => {
      if (!Object.hasOwn(capabilities, capability))
        return Promise.resolve({ status: "unavailable" as const });
      const handler = capabilities[capability];
      if (!handler) return Promise.resolve({ status: "unavailable" as const });
      return runtime.broker.execute(bearer, capability, approvalId, (context, signal) =>
        handler(context, signal, input),
      );
    },
  };
}
