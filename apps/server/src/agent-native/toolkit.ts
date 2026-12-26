import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import type { createAuthenticatedBridge } from "./bridge.ts";

type Bridge = ReturnType<typeof createAuthenticatedBridge>;
/** Installed only by a trusted host with a shared broker and private connection. */
export class NativeHost extends Context.Service<NativeHost, Bridge>()(
  "t3/agent-native/toolkit/NativeHost",
) {}
/** Bound by MCP middleware to a provider credential for this request only. */
export class NativeRequest extends Context.Service<
  NativeRequest,
  {
    readonly request: (capability: string) => ReturnType<Bridge["request"]>;
    readonly execute: (
      capability: string,
      approvalId: string,
      input: unknown,
    ) => ReturnType<Bridge["execute"]>;
  }
>()("t3/agent-native/toolkit/NativeRequest") {}

export function bindNativeRequest(provider: boolean, host: Bridge | undefined, token: string) {
  return NativeRequest.of({
    request: (capability) =>
      provider && host
        ? host.request(token, capability)
        : Promise.resolve({ status: "unauthenticated" as const }),
    execute: (capability, approvalId, input) =>
      provider && host
        ? host.execute(token, capability, approvalId, input)
        : Promise.resolve({ status: "unauthenticated" as const }),
  });
}

const result = Schema.Struct({
  status: Schema.String,
  approvalId: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.Unknown),
});
const shared = {
  success: result,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    NativeRequest,
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};
export const NativeToolkit = Toolkit.make(
  Tool.make("t3_native_approval_request", {
    ...shared,
    description: "Request approval for an available native capability.",
    parameters: Schema.Struct({ capability: Schema.String }),
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_native_execute", {
    ...shared,
    description: "Execute an approved native capability.",
    parameters: Schema.Struct({
      capability: Schema.String,
      approvalId: Schema.String,
      input: Schema.Unknown,
    }),
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
export const nativeHandlers = McpToolAccess.toLayer(NativeToolkit, {
  t3_native_approval_request: McpToolAccess.actsAsCaller(({ capability }) =>
    Effect.gen(function* () {
      const request = yield* NativeRequest;
      const outcome = yield* Effect.promise(() => request.request(capability));
      return outcome.status === "ok"
        ? { status: outcome.status, approvalId: outcome.value.id }
        : { status: outcome.status };
    }),
  ),
  t3_native_execute: McpToolAccess.actsAsCaller(({ capability, approvalId, input }) =>
    Effect.gen(function* () {
      const request = yield* NativeRequest;
      const outcome = yield* Effect.promise(() => request.execute(capability, approvalId, input));
      return outcome.status === "ok"
        ? { status: outcome.status, value: outcome.value }
        : { status: outcome.status };
    }),
  ),
});
