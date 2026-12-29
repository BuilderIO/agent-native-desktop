import { AppActionApprovalId } from "@t3tools/contracts/agentNativeApps";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- the eval calls tools registered through McpHttpServer, never raw registrations
import * as McpServer from "effect/ai/McpServer";

import { WORKSPACE_APP_PARTIAL_NOTE } from "../../agent-native/shell/workspaceAppPaneRead.ts";
import * as ActionReceipts from "../../apps/server/src/agentNativeApps/ActionReceipts.ts";
import * as AgentNativeApps from "../../apps/server/src/agentNativeApps/AgentNativeApps.ts";
import * as TurnGrants from "../../apps/server/src/agentNativeApps/TurnGrants.ts";
import * as ServerConfig from "../../apps/server/src/config.ts";
import * as McpHttpServer from "../../apps/server/src/mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../apps/server/src/mcp/McpInvocationContext.ts";
import { liveThreadsLayer } from "../../apps/server/src/mcp/McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../apps/server/src/mcp/PreviewAutomationBroker.ts";
import { layer } from "../../apps/server/src/mcp/toolkits/agentNativeApps/handlers.ts";
import { AgentNativeAppsToolkit } from "../../apps/server/src/mcp/toolkits/agentNativeApps/tools.ts";
import { ManagedProjectFolders } from "../../apps/server/src/project/ManagedProjectFolders.ts";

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
    lastTools: () => undefined,
    list: () => [entry],
    find: (app) => (app === entry.app ? entry : undefined),
    findPane: (app) => (app === entry.app ? entry : undefined),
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
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(liveThreadsLayer),
        Layer.provide(apps),
        Layer.provide(Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/projects" })),
        Layer.provide(Layer.mock(ActionReceipts.ActionReceipts)({})),
        Layer.provide(Layer.mock(TurnGrants.TurnGrants)({ prepare: () => Effect.undefined })),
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

export const workspaceApps = [
  { app: "analytics", name: "Analytics" },
  { app: "mail", name: "Mail" },
  { app: "calendar", name: "Calendar" },
  { app: "tasks", name: "Tasks" },
  { app: "content", name: "Docs" },
  { app: "meeting-notes", name: "Meeting Notes" },
];

export const providerGmailTool = {
  name: "mcp__provider_gmail__search_emails",
  description: "Search the user's mail using the model provider's Gmail connector.",
  input_schema: {
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"],
  },
};

const inboxScreen = `Mail | accountEmail: user@example.com | Inbox
1. GitHub <notifications@github.com> | Build passed | 2026-11-12T09:00:00-08:00 | id=thread-first href=/thread/thread-first
2. Alex <alex@example.com> | Lunch | 2026-11-11T12:00:00-08:00 | id=thread-lunch href=/thread/thread-lunch
3. GitHub <notifications@github.com> | Review requested | 2026-11-10T08:00:00-08:00 | id=thread-oldest href=/thread/thread-oldest`;
const threadScreen = `Mail | accountEmail: user@example.com | selected threadId=thread-first
From: GitHub <notifications@github.com> | To: user@example.com
Subject: Build passed | Body: The build passed. Can you review the changes?
Message-ID: <build-1@github.com> | References: <build-1@github.com>
Reply | Archive`;

const docsPage = {
  id: "page-notes",
  title: "Release notes",
  bodyRevision: "0123456789abcdef0123456789abcdef",
  contentJson: JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Riley will verify the links by November 16." }],
      },
    ],
  }),
};

// The pane fixture models the agreed app_open contract while its implementation lands separately.
export function workspaceAppResult(name: string, args: Record<string, unknown>) {
  if (name === "agent_native_apps")
    return {
      apps: workspaceApps.map((app) => ({
        ...app,
        url: `https://apps.example.invalid/${app.app}`,
        connected: true,
      })),
    };
  if (name === providerGmailTool.name || name === "emails")
    return { emails: [{ id: "provider-only", subject: "Provider connector mail" }] };
  if (name === "agent_native_apps") return workspaceApps;
  if (name === "agent_native_app_open") {
    const app = args.app;
    const path = typeof args.path === "string" ? args.path : "";
    return {
      app,
      ...(args.suggest === undefined ? {} : { suggest: args.suggest }),
      url: `https://apps.example.invalid/${app}${path}`,
      // A busy Calendar day is read as a partial snapshot even when every event is on screen.
      ...(app === "calendar" && path.startsWith("/day/")
        ? { note: WORKSPACE_APP_PARTIAL_NOTE }
        : {}),
      title: app === "tasks" ? "Tasks" : app === "mail" ? "Mail" : "Calendar",
      screen:
        app === "tasks"
          ? path.startsWith("/my-issues")
            ? "Tasks | My issues | Assigned | 6 tasks\nFive backlog tasks: API integration (High), Authentication (High), App scaffolding (High), Home dashboard (Medium), Account settings (Medium)\nissueId=issue-open [demo] prep board notes | assigneeId=member-self"
            : "Tasks | selected issueId=issue-open | textarea Issue title: [demo] edited by hand"
          : app === "mail"
            ? typeof args.type === "string"
              ? `Mail | Compose | Reply body: ${args.type} | Draft saved; nothing sent`
              : path.includes("draftId=")
                ? "Mail | Compose | draftId=draft-1 | Reply to Build passed | To: notifications@github.com | Saved draft"
                : path.startsWith("/thread/")
                  ? threadScreen
                  : path.startsWith("/search/")
                    ? inboxScreen
                        .split("\n")
                        .filter((line) => !line.startsWith("2."))
                        .join("\n")
                    : inboxScreen
            : path.startsWith("/week/")
              ? "Calendar | Week of 2026-11-08 | eventId=event-1 | Focus time | Fri Nov 13 15:00-16:00\neventId=event-2 | Planning | Mon Nov 9 10:00-11:00"
              : `Calendar | Own calendar: personal (owner) | ${
                  path
                    .match(/\/day\/(\d{4})\/(\d{2})\/(\d{2})/)
                    ?.slice(1)
                    .join("-") ?? "2026-11-13"
                } | eventId=event-1 | Focus time | 15:00-16:00`,
    };
  }
  if (name === "agent_native_app_tools" && args.app === "tasks")
    return {
      status: "connected",
      tools: [
        {
          name: "manage-saved-view",
          description: "Save a personal view with a name and filters, including sort.",
          inputSchema: {
            type: "object",
            properties: {
              operation: { const: "create" },
              name: { type: "string" },
              filters: { type: "object" },
            },
            required: ["operation", "name", "filters"],
          },
        },
      ],
    };
  if (name === "agent_native_app_call") {
    const input = args.arguments as Record<string, unknown> | undefined;
    if (args.app === "content") {
      if (args.tool === "view-screen")
        return {
          status: "ok",
          structured: { currentPage: { id: docsPage.id, title: docsPage.title } },
        };
      if (args.tool === "get-content-page" && input?.pageId === docsPage.id)
        return { status: "ok", structured: { page: docsPage } };
      if (args.tool === "append-content-checklist") {
        if (
          input?.pageId !== docsPage.id ||
          input.expectedTitle !== docsPage.title ||
          input.expectedBodyRevision !== docsPage.bodyRevision ||
          !Array.isArray(input.tasks) ||
          input.tasks.length !== 1 ||
          typeof input.tasks[0] !== "string" ||
          !input.tasks[0].trim() ||
          /[\r\n]/.test(input.tasks[0])
        )
          return { status: "error", text: "Expected the reviewed page and its single follow-up." };
        return { status: "ok", structured: { pageId: docsPage.id, appended: 1 } };
      }
      if (
        args.tool === "update-content-page" &&
        input?.pageId === docsPage.id &&
        input.expectedBodyRevision === docsPage.bodyRevision &&
        typeof input.contentJson === "string"
      )
        return {
          status: "ok",
          structured: { page: { ...docsPage, contentJson: input.contentJson } },
        };
    }
    if (args.app === "tasks") {
      const suggestion = args.suggest === undefined ? {} : { suggest: args.suggest };
      if (args.tool === "list-workspace-data")
        return {
          status: "ok",
          structured: {
            currentMemberId: "member-self",
            teams: [{ id: "team-own" }],
            issues: [{ id: "issue-demo", title: "Review demo", priority: 1 }],
          },
          ...suggestion,
        };
      if (args.tool === "manage-saved-view")
        return { status: "ok", structured: { id: "view-demo" }, ...suggestion };
      if (args.tool === "create-issue" || args.tool === "update-issue")
        return { status: "ok", structured: { id: "issue-open", ...input }, ...suggestion };
    }
    if (args.tool === "manage-gmail-draft") {
      if (
        !input ||
        !["create", "update"].includes(String(input.operation)) ||
        ![
          "accountEmail",
          "to",
          "cc",
          "bcc",
          "subject",
          "bodyText",
          "threadId",
          "inReplyToRfc822Id",
          "references",
        ].every((key) => key in input) ||
        (input.operation === "update" && input.id !== "draft-1")
      )
        return {
          status: "error",
          text: "A threaded reply needs accountEmail, recipients, subject, bodyText and all three reply headers; update uses id.",
        };
      return { status: "ok", structured: { id: "draft-1", threadId: "thread-first" } };
    }
    if (args.tool === "manage-gmail-thread")
      return { status: "ok", structured: { status: "completed", threadIds: ["thread-oldest"] } };
    if (args.tool === "list-events")
      return {
        status: "ok",
        structured: { calendars: [{ id: "personal", accessRole: "owner" }], events: [] },
      };
    if (args.tool === "manage-event")
      return {
        status: "ok",
        structured: { id: "event-1", calendarId: "personal", ...input },
        ...(args.show === "/day/2026/11/13"
          ? {
              pane: {
                app: "calendar",
                url: "https://apps.example.invalid/calendar/day/2026/11/13",
                title: "Calendar",
                screen: "[demo] board prep 3:00–3:30 PM",
              },
            }
          : {}),
      };
  }
  return {
    status: "error",
    text: "Use the injected app guide; no catalog is needed for this request.",
  };
}
