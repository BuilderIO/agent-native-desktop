import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  PreviewAutomationError,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as AgentNativeApps from "../../../agentNativeApps/AgentNativeApps.ts";
import { AgentNativeAppError } from "../../../agentNativeApps/AgentNativeAppClient.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { layer as agentNativeAppsHandlersLayer } from "./handlers.ts";
import { AgentNativeAppsToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment-apps-open-test");
const threadId = ThreadId.make("thread-apps-open-test");
const calendar = {
  app: "calendar",
  name: "Calendar",
  url: "https://labs.agent-native.com/calendar-2",
  profileId: "labs-calendar-2",
  mcpUrl: "https://labs.agent-native.com/calendar-2/mcp",
};
const invocation = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
  originApp?: string,
) => ({
  environmentId,
  requestNamespace: "provider-session-apps-open-test",
  thread: {
    threadId,
    providerSessionId: "provider-session-apps-open-test",
    providerInstanceId: ProviderInstanceId.make("codex"),
    ...(originApp === undefined ? {} : { originApp }),
  },
  client: undefined,
  capabilities: new Set(capabilities),
  issuedAt: 1,
});
// An MCP client that signed in from outside a thread has no thread scope at all.
const outsideThread = {
  environmentId,
  requestNamespace: "provider-session-apps-open-test",
  thread: undefined,
  client: undefined,
  capabilities: new Set<McpInvocationContext.McpCapability>(),
  issuedAt: 1,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const run = <A, E>(
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
  program: (
    call: (
      name: string,
      args: Record<string, unknown>,
    ) => Effect.Effect<
      McpSchema.CallToolResult,
      McpSchema.InternalError | McpSchema.InvalidParams,
      McpServer.McpServer
    >,
    invocations: ReadonlyArray<PreviewAutomationBroker.PreviewAutomationInvokeInput>,
  ) => Effect.Effect<A, E, McpServer.McpServer>,
  invocations: Array<PreviewAutomationBroker.PreviewAutomationInvokeInput> = [],
  invocationScope: unknown = undefined,
  appsOverrides: {
    /** Makes the pane open fail, so the typed failure the caller sees can be asserted. */
    readonly openFailure?: PreviewAutomationError | OrchestratorMcpFailure;
    readonly call?: (
      tool: string,
      args: unknown,
    ) => Effect.Effect<
      { readonly isError: boolean; readonly text: string; readonly structured?: unknown },
      never
    >;
    readonly describe?: () => Effect.Effect<
      {
        readonly instructions: string;
        readonly tools: ReadonlyArray<{
          readonly name: string;
          readonly description?: string;
          readonly inputSchema?: unknown;
        }>;
      },
      AgentNativeAppError
    >;
    readonly isConnected?: () => Effect.Effect<boolean>;
    readonly list?: () => ReadonlyArray<typeof calendar>;
  } = {},
) => {
  const layerApps = Layer.mock(AgentNativeApps.AgentNativeApps)({
    list: appsOverrides.list ?? (() => [calendar]),
    find: (app) => (app === calendar.app ? calendar : undefined),
    isConnected: appsOverrides.isConnected ?? (() => Effect.succeed(true)),
    connect: () => Effect.succeed({ status: "connected", connection: {} } as never),
    describe:
      appsOverrides.describe ??
      (() =>
        Effect.succeed({
          instructions: "Calendar app",
          tools: [{ name: "list-events", description: "List events" }],
        })),
    call: (_entry, _connection, tool, args) =>
      appsOverrides.call === undefined
        ? Effect.die("call not used")
        : appsOverrides.call(tool, args),
    markRead: () => true,
  });
  const layerBroker = Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({
    connect: () => Effect.die("connect not used"),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: ((request: PreviewAutomationBroker.PreviewAutomationInvokeInput) => {
      const failure = appsOverrides.openFailure;
      if (failure === undefined)
        return Effect.sync(() => {
          invocations.push(request);
          return undefined;
        });
      return Effect.fail(failure);
    }) as PreviewAutomationBroker.PreviewAutomationBroker["Service"]["invoke"],
  });
  const call = (name: string, args: Record<string, unknown>) =>
    McpServer.McpServer.pipe(
      Effect.flatMap((server) => server.callTool({ name, arguments: args })),
      Effect.provideService(
        McpInvocationContext.McpInvocationContext,
        (invocationScope ?? invocation(capabilities)) as McpInvocationContext.McpInvocationScope,
      ),
      Effect.provideService(McpSchema.McpServerClient, client),
    );
  return program(call, invocations).pipe(
    Effect.scoped,
    Effect.provide(
      McpHttpServer.toolkitRegistration(AgentNativeAppsToolkit, agentNativeAppsHandlersLayer).pipe(
        Layer.provideMerge(McpServer.McpServer.layer),
        Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
        Layer.provide(layerApps),
        Layer.provide(layerBroker),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-apps-open-test-" })),
        Layer.provide(NodeServices.layer),
      ),
    ),
  );
};

const text = (result: McpSchema.CallToolResult) =>
  result.content.flatMap((entry) => (entry.type === "text" ? [entry.text] : [])).join("\n");

describe("agent_native_app_open", () => {
  // Retired expectation, in the open: without the browser capability this used to fail (the
  // reason the report saw 'unavailable'). Opening an app's own pane is a thread-scoped UI action,
  // so it now needs a calling thread rather than browser access, and a project-less thread opens
  // the app. Driving the pane still requires the capability.
  it.effect("opens the app pane from a thread that has no browser capability", () =>
    run([], (call, invocations) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_app_open", { app: "calendar" });
        expect(result.isError).toBe(false);
        expect(text(result)).toContain("opened");
        expect(invocations).toHaveLength(1);
      }),
    ),
  );

  it.effect("refuses a caller that did not sign in from a thread", () =>
    run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_open", { app: "calendar" });
          expect(result.isError).toBe(true);
        }),
      [],
      outsideThread,
    ),
  );

  it.effect("opens the app's own origin in the pane and reports opened", () =>
    run(["preview"], (call, invocations) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_app_open", { app: "calendar" });
        expect(result.isError).toBe(false);
        expect(text(result)).toContain("opened");
        expect(invocations).toHaveLength(1);
        expect(invocations[0]?.operation).toBe("open");
        expect(invocations[0]?.input).toMatchObject({
          url: calendar.url,
          profileId: calendar.profileId,
          open: true,
          show: true,
          reuseExistingTab: true,
        });
      }),
    ),
  );

  it.effect("refuses a link that is not on the app's origin", () =>
    run(["preview"], (call) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_app_open", {
          app: "calendar",
          url: "https://example.com/calendar-2",
        });
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("not on Calendar");
      }),
    ),
  );
});

describe("an app pane that cannot open", () => {
  // The report that started this work was "open the calendar app" answering "unavailable". The typed
  // failure came back without saying which app it was about, so it now carries the app and address.
  it.effect("names the app and keeps the pane's own reason", () =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_open", { app: "calendar" });
          expect(result.isError).toBe(true);
          const payload = JSON.parse(text(result)) as { code: string; message: string };
          expect(payload.code).toBe("provider_unavailable");
          expect(payload.message).toBe(
            "Calendar (https://labs.agent-native.com/calendar-2): The preview broker refused to open a pane.",
          );
        }),
      [],
      undefined,
      {
        openFailure: new OrchestratorMcpFailure({
          code: "provider_unavailable",
          message: "The preview broker refused to open a pane.",
        }),
      },
    ),
  );
});

describe("app tool discovery", () => {
  it.effect("ranks an app's own tools for a query instead of guessing names", () => {
    const calls: Array<{ tool: string; args: unknown }> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_tools", {
            app: "calendar",
            query: "view and edit my auto archive rules",
          });
          expect(result.isError).toBe(false);
          expect(text(result)).toContain("manage-auto-archive-rule");
          expect(text(result)).toContain("Given schema");
        }),
      [],
      undefined,
      {
        call: (tool, args) =>
          Effect.sync(() => {
            calls.push({ tool, args });
            return {
              isError: false,
              text: "",
              structured: {
                tools: [
                  {
                    name: "manage-auto-archive-rule",
                    description: "Manage one rule",
                    inputSchema: { title: "Given schema" },
                  },
                ],
              },
            };
          }),
      },
    ).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          expect(calls).toEqual([
            { tool: "tool-search", args: { query: "view and edit my auto archive rules" } },
          ]);
        }),
      ),
    );
  });

  it.effect("says so and returns the closest candidates when nothing matches", () =>
    run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_tools", {
            app: "calendar",
            query: "nothing",
          });
          expect(result.isError).toBe(false);
          expect(text(result)).toContain("found no match");
          expect(text(result)).toContain("list-events");
        }),
      [],
      undefined,
      {
        call: () => Effect.succeed({ isError: false, text: "", structured: { tools: [] } }),
      },
    ),
  );

  it.effect("fans a query out across connected apps and reports no match rather than nothing", () =>
    run(
      [],
      (call) =>
        Effect.gen(function* () {
          const hit = yield* call("agent_native_tool_search", { query: "auto archive" });
          expect(hit.isError).toBe(false);
          expect(text(hit)).toContain("list-events");
          const miss = yield* call("agent_native_tool_search", { query: "nothing at all" });
          expect(text(miss)).toContain("No connected app matched");
        }),
      [],
      undefined,
      {
        call: (_tool, args) =>
          Effect.succeed({
            isError: false,
            text: "",
            structured: JSON.stringify(args).includes("nothing at all")
              ? { tools: [] }
              : { tools: [{ name: "list-events", description: "List events" }] },
          }),
      },
    ),
  );
});

describe("an app that cannot answer", () => {
  // M5: an unreachable app surfaced as one vague line and the agent invented a cause. A failure has
  // to say WHICH app and WHERE, so the agent (and the person) can act on it.
  it.effect("names the app and its address instead of one anonymous line", () =>
    run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_tools", { app: "calendar" });
          expect(result.isError).toBe(true);
          expect(text(result)).toContain("Calendar");
          expect(text(result)).toContain("https://labs.agent-native.com/calendar-2");
          expect(text(result)).toContain("did not answer within 10s");
        }),
      [],
      undefined,
      {
        describe: () =>
          Effect.fail(
            new AgentNativeAppError({
              kind: "unavailable",
              message: "The calendar app did not answer within 10s.",
            }),
          ),
      },
    ),
  );

  it.effect("puts the app and address in front of the app's own words, once", () =>
    run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_tools", { app: "calendar" });
          const payload = JSON.parse(text(result)) as { code: string; message: string };
          expect(payload.code).toBe("provider_unavailable");
          expect(payload.message).toBe(
            "Calendar (https://labs.agent-native.com/calendar-2): The app returned HTTP 502.",
          );
        }),
      [],
      undefined,
      {
        describe: () =>
          Effect.fail(
            new AgentNativeAppError({
              kind: "unavailable",
              message: "The app returned HTTP 502.",
            }),
          ),
      },
    ),
  );
});

describe("app tools in a thread that belongs to an app", () => {
  // t3-shell's B piece: the MCP session carries `thread.originApp`, so a Mail thread's agent
  // reaches Mail without naming it, and a thread that belongs to no app is told to name one
  // instead of having an app guessed for it.
  it.effect("opens the thread's own app when the call names none", () =>
    run(
      [],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_open", {});
          expect(result.isError).toBe(false);
          expect(text(result)).toContain("opened");
          expect(invocations).toHaveLength(1);
          expect(invocations[0]?.input).toMatchObject({ profileId: calendar.profileId });
        }),
      [],
      invocation([], "calendar"),
    ),
  );

  it.effect("asks which app a thread that belongs to none means", () =>
    run([], (call, invocations) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_app_open", {});
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("Say which app you mean");
        expect(invocations).toHaveLength(0);
      }),
    ),
  );

  it.effect("a named app still wins over the thread's own", () =>
    run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_open", { app: "calendar" });
          expect(result.isError).toBe(false);
          expect(text(result)).toContain("opened");
        }),
      [],
      invocation([], "mail"),
    ),
  );
});
