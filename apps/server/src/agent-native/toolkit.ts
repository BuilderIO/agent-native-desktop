import * as AppCustomization from "./AppCustomization.ts";
import {
  AppCustomizationInput,
  AppCustomizationStatus,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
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
  }),
  Tool.make("t3_native_execute", {
    ...shared,
    description: "Execute an approved native capability.",
    parameters: Schema.Struct({
      capability: Schema.String,
      approvalId: Schema.String,
      input: Schema.Unknown,
    }),
  }),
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

export const AppCustomizationToolkit = Toolkit.make(
  Tool.make("t3_customize_app", {
    description:
      "Customize an installed app’s SOFTWARE: use when the user asks to change, redesign, or add a feature to an app (for example, combine inboxes in Mail). Prepare its source project, then start a normal coding thread in the returned projectId; edit the app source and Apply to build. This is not for app data operations such as archiving emails or scheduling events. Reuse the configured source workspace. Server edits need a separate runtime.",
    parameters: AppCustomizationInput,
    success: AppCustomizationStatus,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      AppCustomization.AppCustomization,
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService.ThreadManagementService,
    ],
  }),
);
export const appCustomizationHandlers = McpToolAccess.toLayer(AppCustomizationToolkit, {
  t3_customize_app: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const service = yield* AppCustomization.AppCustomization;
      return yield* service
        .execute(input)
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
    }),
  ),
});
