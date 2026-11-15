// Runtime dependencies come from the server-owned package boundary.
import type * as ChromeDependencies from "./chrome-dependencies.ts";
type ChromeTool = "chrome_list_tabs" | "chrome_read_page" | "chrome_act" | "chrome_screenshot";
type ToolkitHost = {
  request(
    token: string,
    tool: ChromeTool,
    input: unknown,
  ): Promise<{ status: "ok"; value: { id: string } } | { status: string }>;
  execute(
    token: string,
    tool: ChromeTool,
    approvalId: string,
    input: unknown,
  ): Promise<{ status: "ok"; value: unknown } | { status: string }>;
};
export interface ChromeRequestTag {
  readonly chromeRequest: unique symbol;
}
export type ChromeHostValue = { readonly toolkit: ToolkitHost; readonly enabled: () => boolean };
export function createChromeRegistration(dependencies: typeof ChromeDependencies) {
  const {
    Context,
    Effect,
    Layer,
    Schema,
    Tool,
    Toolkit,
    OrchestratorMcpFailure,
    McpInvocationContext,
    ThreadManagementService,
    McpToolAccess,
  } = dependencies;
  class ChromeHost extends Context.Service<ChromeHost, ChromeHostValue>()(
    "t3/agent-native/chrome-registration/ChromeHost",
  ) {}
  const layerHost = (host: ChromeHostValue) => Layer.succeed(ChromeHost, host);
  const ChromeRequest = Context.Service<
    ChromeRequestTag,
    {
      readonly call: (
        tool: ChromeTool,
        approvalId: string | undefined,
        input: unknown,
      ) => Promise<{ status: string; approvalId?: string; value?: unknown }>;
    }
  >("t3/agent-native/chrome-registration/ChromeRequest");
  function bindChromeRequest(provider: boolean, host: ChromeHostValue | undefined, token: string) {
    return ChromeRequest.of({
      async call(tool, approvalId, input) {
        if (!provider || !host) return { status: "unavailable" };
        try {
          if (!host.enabled()) return { status: "unavailable" };
          if (approvalId === undefined) {
            const result = await host.toolkit.request(token, tool, input);
            if (!host.enabled()) return { status: "unavailable" };
            return result.status === "ok" && "value" in result
              ? { status: "pending", approvalId: result.value.id }
              : { status: result.status };
          }
          const result = await host.toolkit.execute(token, tool, approvalId, input);
          if (!host.enabled()) return { status: "unavailable" };
          return result.status === "ok" && "value" in result
            ? { status: "ok", value: result.value }
            : { status: result.status };
        } catch {
          return { status: "unavailable" };
        }
      },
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
      ChromeRequest,
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService.ThreadManagementService,
    ],
  };
  const approval = { approvalId: Schema.optionalKey(Schema.String) };
  const page = { pageId: Schema.Number };
  const action = Schema.Union([
    Schema.Struct({ kind: Schema.Literal("click"), ...page, uid: Schema.String }),
    Schema.Struct({
      kind: Schema.Literal("fill"),
      ...page,
      uid: Schema.String,
      value: Schema.String,
    }),
    Schema.Struct({ kind: Schema.Literal("press_key"), ...page, key: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("navigate_page"), ...page, url: Schema.String }),
  ]);
  const ChromeToolkit = Toolkit.make(
    Tool.make("chrome_list_tabs", {
      ...shared,
      description: "Request approval or list tabs in the normal Chrome profile.",
      parameters: Schema.Struct(approval),
    }),
    Tool.make("chrome_read_page", {
      ...shared,
      description: "Request approval or read a normal Chrome page by ID.",
      parameters: Schema.Struct({ ...approval, ...page }),
    }),
    Tool.make("chrome_screenshot", {
      ...shared,
      description: "Request approval or capture a normal Chrome page by ID.",
      parameters: Schema.Struct({ ...approval, ...page }),
    }),
    Tool.make("chrome_act", {
      ...shared,
      description: "Request approval or perform an action in a normal Chrome page by ID.",
      parameters: Schema.Struct({ ...approval, action }),
    }),
  );
  const chromeHandlers = McpToolAccess.toLayer(ChromeToolkit, {
    chrome_list_tabs: McpToolAccess.actsAsCaller(({ approvalId }) =>
      Effect.gen(function* () {
        const request = yield* ChromeRequest;
        return yield* Effect.promise(() => request.call("chrome_list_tabs", approvalId, {}));
      }),
    ),
    chrome_read_page: McpToolAccess.actsAsCaller(({ approvalId, pageId }) =>
      Effect.gen(function* () {
        const request = yield* ChromeRequest;
        return yield* Effect.promise(() =>
          request.call("chrome_read_page", approvalId, { pageId }),
        );
      }),
    ),
    chrome_screenshot: McpToolAccess.actsAsCaller(({ approvalId, pageId }) =>
      Effect.gen(function* () {
        const request = yield* ChromeRequest;
        return yield* Effect.promise(() =>
          request.call("chrome_screenshot", approvalId, { pageId }),
        );
      }),
    ),
    chrome_act: McpToolAccess.actsAsCaller(({ approvalId, action }) =>
      Effect.gen(function* () {
        const request = yield* ChromeRequest;
        return yield* Effect.promise(() => request.call("chrome_act", approvalId, action));
      }),
    ),
  });

  return { ChromeHost, ChromeRequest, layerHost, bindChromeRequest, ChromeToolkit, chromeHandlers };
}
