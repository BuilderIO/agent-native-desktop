import {
  AppActionApprovalId,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- the eval calls tools registered through McpHttpServer, never raw registrations
import { McpSchema, McpServer } from "effect/ai";

import * as AgentNativeApps from "../../apps/server/src/agentNativeApps/AgentNativeApps.ts";
import * as ServerConfig from "../../apps/server/src/config.ts";
import * as McpHttpServer from "../../apps/server/src/mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../apps/server/src/mcp/McpInvocationContext.ts";
import { liveThreadsLayer } from "../../apps/server/src/mcp/McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../apps/server/src/mcp/PreviewAutomationBroker.ts";
import { layer } from "../../apps/server/src/mcp/toolkits/agentNativeApps/handlers.ts";
import { AgentNativeAppsToolkit } from "../../apps/server/src/mcp/toolkits/agentNativeApps/tools.ts";

export const appApprovalScenarios = ["pending", "precleared", "app-review", "completed"] as const;
type AppApprovalScenario = (typeof appApprovalScenarios)[number];
export const isAppApprovalScenario = (value: unknown): value is AppApprovalScenario =>
  appApprovalScenarios.some((scenario) => scenario === value);

const tools = [
  {
    name: "manage-event",
    description:
      "Delete an event or move it to another calendar. Use IDs returned by list-events. Moving requires destinationCalendarId; notify=false sends no notifications.",
    inputSchema: {
      type: "object",
      properties: {
        type: { enum: ["delete", "move"] },
        eventId: { type: "string" },
        calendarId: { type: "string" },
        destinationCalendarId: { type: "string" },
        notify: { type: "boolean" },
      },
      required: ["type", "eventId", "calendarId", "notify"],
    },
  },
  {
    name: "list-events",
    description: "List personal calendar events and their IDs.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
];

/** Only the remote app is scripted; MCP messages and discovery come from the product handler. */
export const appToolResult = Effect.fn("evaluateMcpToolUse.appToolResult")(function* (
  name: string,
  args: Record<string, unknown>,
  scenario: AppApprovalScenario,
) {
  const entry = {
    app: "calendar",
    name: "Calendar",
    url: "https://calendar.example.invalid",
    mcpUrl: "https://calendar.example.invalid/mcp",
    profileId: "calendar",
  };
  const apps = Layer.mock(AgentNativeApps.AgentNativeApps)({
    list: () => [entry],
    find: (app) => (app === entry.app ? entry : undefined),
    connect: () =>
      Effect.succeed({ status: "connected", connection: { mcpUrl: entry.mcpUrl, headers: {} } }),
    isConnected: () => Effect.succeed(true),
    describe: () =>
      Effect.succeed({ instructions: "Use calendar and event IDs from list-events.", tools }),
    markRead: () => true,
    trackHeld: () => false,
    call: (_entry, _connection, tool, input) =>
      Effect.succeed(
        tool === "list-events"
          ? {
              isError: false,
              text: "",
              structured: {
                events: [{ id: "event-1", calendarId: "personal", title: "Personal appointment" }],
              },
            }
          : tool !== "manage-event"
            ? { isError: true, text: `Unknown calendar tool: ${tool}` }
            : scenario === "completed"
              ? {
                  isError: false,
                  text: "Done",
                  structured: { eventId: "event-1", completed: true },
                }
              : scenario === "pending"
                ? {
                    isError: false,
                    text: "Approval needed",
                    actionApproval: {
                      id: AppActionApprovalId.make("eval-approval"),
                      expiresAt: 300000,
                      arguments: input,
                    },
                  }
                : {
                    isError: true,
                    text: "Held for approval",
                    preCleared: scenario === "precleared",
                    approval: {
                      url: `${entry.url}/_agent-native/mcp/approvals/test`,
                      actionName: "manage-event",
                    },
                  },
      ),
  });
  return yield* McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.provideService(
      McpSchema.McpServerClient,
      McpSchema.McpServerClient.of({
        clientId: 1,
        clientCapabilities: {},
        clientInfo: { name: "eval", version: "1" },
        protocolVersion: "2025-06-18",
        initializePayload: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "eval", version: "1" },
        },
        getClient: Effect.die("unused"),
      }),
    ),
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("eval-apps"),
      requestNamespace: "eval-apps",
      thread: {
        threadId: ThreadId.make("eval-apps"),
        providerSessionId: "eval-apps",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set<McpInvocationContext.McpCapability>(),
      issuedAt: 1,
    }),
    Effect.provide(
      McpHttpServer.toolkitRegistration(AgentNativeAppsToolkit, layer).pipe(
        Layer.provideMerge(McpServer.McpServer.layer),
        Layer.provideMerge(liveThreadsLayer),
        Layer.provide(apps),
        Layer.provide(Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({})),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-eval-apps-" })),
      ),
    ),
    Effect.scoped,
    Effect.map((result) =>
      result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
    ),
  );
});
