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

import { appActionAsksThePerson } from "../../apps/server/src/agentNativeApps/appActionApproval.ts";
import * as AgentNativeApps from "../../apps/server/src/agentNativeApps/AgentNativeApps.ts";
import * as ServerConfig from "../../apps/server/src/config.ts";
import * as McpHttpServer from "../../apps/server/src/mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../apps/server/src/mcp/McpInvocationContext.ts";
import { liveThreadsLayer } from "../../apps/server/src/mcp/McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../apps/server/src/mcp/PreviewAutomationBroker.ts";
import { layer } from "../../apps/server/src/mcp/toolkits/agentNativeApps/handlers.ts";
import { AgentNativeAppsToolkit } from "../../apps/server/src/mcp/toolkits/agentNativeApps/tools.ts";

/** Exercises server-held and app-held results through the real handler without contacting an app. */
export const heldAppCall = Effect.fn("evaluateMcpToolUse.heldAppCall")(function* (
  args: Record<string, unknown>,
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
    describe: () => Effect.succeed({ instructions: "", tools: [] }),
    markRead: () => true,
    trackHeld: () => false,
    call: (_entry, _connection, tool, input) =>
      Effect.succeed(
        appActionAsksThePerson(tool, input)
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
              approval: {
                url: `${entry.url}/_agent-native/mcp/approvals/test`,
                actionName: "manage-event",
              },
            },
      ),
  });
  return yield* McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: "agent_native_app_call", arguments: args })),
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
