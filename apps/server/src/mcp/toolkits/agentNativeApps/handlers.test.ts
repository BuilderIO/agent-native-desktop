import * as ActionReceipts from "../../../agentNativeApps/ActionReceipts.ts";
import * as ModIdea from "../../../feedback/modIdea.ts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as ServerSettings from "../../../serverSettings.ts";
import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AppActionApprovalId } from "@t3tools/contracts/agentNativeApps";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import { MessageId, RunId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  PreviewAutomationClientDisconnectedError,
  PreviewAutomationError,
  PreviewAutomationNoAvailableHostError,
  PreviewAutomationTimeoutError,
} from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import { taskOutcome } from "../../../telemetry/TaskOutcome.ts";
import * as TurnGrants from "../../../agentNativeApps/TurnGrants.ts";
import * as AgentNativeApps from "../../../agentNativeApps/AgentNativeApps.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { AgentNativeAppError } from "../../../agentNativeApps/AgentNativeAppClient.ts";
import { ManagedProjectFolders } from "../../../project/ManagedProjectFolders.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as AnalyticsService from "../../../telemetry/AnalyticsService.ts";
import * as Queue from "effect/Queue";

const environmentId = EnvironmentId.make("environment-apps-open-test");
const threadId = ThreadId.make("thread-apps-open-test");
const calendar = {
  app: "calendar",
  name: "Calendar",
  url: "https://labs.agent-native.com/calendar-2",
  profileId: "labs-calendar-2",
  mcpUrl: "https://labs.agent-native.com/calendar-2/mcp",
};
// Hidden from `list()` and `find()`: the agent never calls Dispatch, but its pane can be opened.
const dispatchPane = {
  app: "dispatch",
  name: "Dispatch",
  url: "https://labs.agent-native.com/dispatch",
  profileId: "dispatch",
  mcpUrl: "https://labs.agent-native.com/dispatch/mcp",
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
      McpSchema.InternalError | McpSchema.InvalidParams | McpSchema.McpErrorBase,
      McpServer.McpServer
    >,
    invocations: ReadonlyArray<PreviewAutomationBroker.PreviewAutomationInvokeInput>,
  ) => Effect.Effect<A, E, McpServer.McpServer>,
  invocations: Array<PreviewAutomationBroker.PreviewAutomationInvokeInput> = [],
  invocationScope?: unknown,
  appsOverrides: {
    /** Makes the pane open fail, so the typed failure the caller sees can be asserted. */
    readonly openFailure?: PreviewAutomationError | OrchestratorMcpFailure;
    /** Refuses opens that name a profile, like a browser pane that lists only its own profiles. */
    readonly rejectsProfiles?: boolean;
    readonly canvasRun?: TurnGrants.TurnGrants["Service"]["canvasRun"];
    readonly planMode?: boolean;
    readonly runtimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
    readonly editorTurn?: {
      appId: string;
      worktreePath?: string;
      scratch?: boolean;
      sourceEditor?: "unsupported";
      noInitialView?: boolean;
      prompt: string;
      runId: RunId;
      replacementRunId?: RunId;
      provider?: string;
      /** Messages steered into the running turn, in order, after the one that started it. */
      steers?: ReadonlyArray<{
        readonly prompt: string;
        readonly creationSource?: "web" | "server";
        readonly view?: { readonly appId: string; readonly sourceEditor?: string } | undefined;
      }>;
    };
    readonly call?: (
      tool: string,
      args: unknown,
      entry: typeof calendar,
      caller: AgentNativeApps.AppActionCaller,
    ) => Effect.Effect<AgentNativeApps.GatedAppToolCallResult, AgentNativeAppError>;
    readonly describe?: (entry: typeof calendar) => Effect.Effect<
      {
        readonly instructions: string;
        readonly tools: ReadonlyArray<{
          readonly name: string;
          readonly description?: string;
          readonly inputSchema?: unknown;
          readonly annotations?: { readonly readOnlyHint?: boolean };
        }>;
      },
      AgentNativeAppError
    >;
    readonly isConnected?: (entry: typeof calendar) => Effect.Effect<boolean>;
    /** Whether the connection a call started on is still the signed-in one when it lands. */
    readonly isConnectionCurrent?: () => boolean;
    /** Each receipt the handler asked to record, with the object that write created. */
    readonly onRecord?: (label: string, created: unknown) => void;
    readonly list?: () => ReadonlyArray<typeof calendar>;
    readonly onMarkRead?: (app: string, tool: string) => void;
    readonly schemaDelivered?: () => boolean;
    readonly lostConnection?: (app: string) => boolean;
    readonly connectionReadError?: (app: string) => boolean;
    readonly onConnect?: () => void;
    /** Runs the real connect's approval step: the handler's `openApproval` with a device page. */
    readonly approveOnConnect?: boolean;
    readonly onPaneContext?: (context: unknown) => void;
    readonly livePaneResponse?: () => unknown;
    readonly latestUserAuthoredMessageAt?: () => DateTime.Utc | null;
    /** Answers one pane request itself (a tab claim, say); undefined keeps the default page. */
    readonly paneResponse?: (
      request: PreviewAutomationBroker.PreviewAutomationInvokeInput,
    ) => unknown;
    /** Receives each analytics event the recorder sends; without it nothing is recorded. */
    readonly analytics?: (event: string, properties: Record<string, unknown>) => void;
    /** Fails one pane request, as a deadline or a desktop restart does. */
    readonly paneFailure?: (
      request: PreviewAutomationBroker.PreviewAutomationInvokeInput,
    ) => PreviewAutomationError | undefined;
  } = {},
) => {
  const connectionReads = new Map<string, number>();
  const heldCalls = new Set<string>();
  const threadPanes = new Map<string, ReturnType<typeof AgentNativeApps.observeThreadPane>>();
  const layerApps = Layer.mock(AgentNativeApps.AgentNativeApps)({
    credentialEpoch: () => Effect.succeed(0),
    isConnectionCurrent: () => Effect.sync(() => appsOverrides.isConnectionCurrent?.() ?? true),
    lastTools: () => undefined,
    manifest: () => Effect.undefined,
    rememberThreadPane: (id, pane, userMessageAt) =>
      Effect.sync(() => {
        const observed = AgentNativeApps.observeThreadPane(
          threadPanes.get(id),
          pane,
          userMessageAt,
        );
        threadPanes.set(id, observed);
        return observed;
      }),
    rememberPaneContext: (_entry, context) =>
      Effect.sync(() => appsOverrides.onPaneContext?.(context)),
    list: appsOverrides.list ?? (() => [calendar]),
    find: (app) => (appsOverrides.list ?? (() => [calendar]))().find((entry) => entry.app === app),
    findPane: (app) =>
      (appsOverrides.list ?? (() => [calendar]))().find((entry) => entry.app === app) ??
      (app.toLowerCase() === "dispatch" ? dispatchPane : undefined),
    isConnected: appsOverrides.isConnected ?? (() => Effect.succeed(true)),
    storedConnection: (entry) => {
      const reads = (connectionReads.get(entry.app) ?? 0) + 1;
      connectionReads.set(entry.app, reads);
      if (appsOverrides.connectionReadError?.(entry.app))
        return Effect.fail(
          new AgentNativeAppError({ kind: "unavailable", message: "Store unavailable" }),
        );
      return Effect.succeed(
        appsOverrides.lostConnection?.(entry.app) && reads > 1
          ? Option.none()
          : Option.some({} as never),
      );
    },
    connect: (entry, openApproval) => {
      appsOverrides.onConnect?.();
      if (appsOverrides.approveOnConnect)
        return openApproval(
          `${calendar.url}/_agent-native/mcp/connect?user_code=ABCD-1234`,
          entry.profileId,
        ).pipe(
          Effect.orElseSucceed(() => false),
          Effect.as({ status: "connected", connection: {} } as never),
        );
      return Effect.succeed(
        (appsOverrides.lostConnection?.(entry.app)
          ? {
              status: "needs_approval",
              verificationUrl: "https://example.invalid/approval",
              opened: false,
            }
          : { status: "connected", connection: {} }) as never,
      );
    },
    describe:
      appsOverrides.describe ??
      (() =>
        Effect.succeed({
          instructions: "Calendar app",
          tools: [{ name: "list-events", description: "List events" }, { name: "tool-search" }],
        })),
    call: (entry, _connection, tool, args, caller) =>
      appsOverrides.call === undefined
        ? Effect.die("call not used")
        : appsOverrides.call(tool, args, entry, caller),
    markRead: (_scope, entry, tool) => {
      appsOverrides.onMarkRead?.(entry.app, tool);
      return appsOverrides.schemaDelivered?.() ?? true;
    },
    trackHeld: (scope, entry, tool, args, held) => {
      const key = JSON.stringify([scope, entry.app, tool, args]);
      const was = heldCalls.delete(key);
      if (held) heldCalls.add(key);
      return was;
    },
  });
  const layerBroker = Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({
    connect: () => Effect.die("connect not used"),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: ((request: PreviewAutomationBroker.PreviewAutomationInvokeInput) => {
      if ((request.input as { operation?: string }).operation === "liveContext")
        return Effect.succeed(appsOverrides.livePaneResponse?.() ?? {});

      const failure =
        appsOverrides.rejectsProfiles === true &&
        (request.input as { profileId?: string }).profileId !== undefined
          ? new OrchestratorMcpFailure({
              code: "provider_unavailable",
              message: "No browser profile is named that.",
            })
          : appsOverrides.openFailure;
      const paneFailure = failure === undefined ? appsOverrides.paneFailure?.(request) : undefined;
      if (paneFailure !== undefined)
        return Effect.sync(() => invocations.push(request)).pipe(
          Effect.andThen(Effect.fail(paneFailure)),
        );
      if (failure === undefined)
        return Effect.sync(() => {
          invocations.push(request);
          const answer = appsOverrides.paneResponse?.(request);
          if (answer !== undefined) return answer;
          return {
            app: "calendar",
            url: calendar.url,
            title: "Calendar",
            screen: "<untrusted_app_content>Calendar</untrusted_app_content>",
          };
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
      McpHttpServer.layerAgentNativeAppsToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadRecords: (id, fields, filter) =>
              Effect.sync(() => {
                const shell = McpToolAccessTestkit.liveThreadShell(
                  id,
                  appsOverrides.editorTurn?.runId
                    ? { activeRunId: appsOverrides.editorTurn.runId }
                    : {},
                );
                expect(fields).toEqual(["messages"]);
                expect(filter).toEqual({
                  messageRunIds: [shell.activeRunId],
                  messageRoles: ["user"],
                });
                const turn = appsOverrides.editorTurn;
                const userMessage = (
                  suffix: string,
                  text: string,
                  seconds: number,
                  creationSource: "web" | "server",
                  view: { readonly appId: string; readonly sourceEditor?: string } | undefined,
                ) => ({
                  id: MessageId.make("message:" + shell.activeRunId + suffix),
                  threadId: id,
                  runId: shell.activeRunId,
                  nodeId: null,
                  createdBy: "user" as const,
                  creationSource,
                  role: "user" as const,
                  text,
                  attachments: [],
                  streaming: false,
                  createdAt: DateTime.add(shell.createdAt, { seconds }),
                  updatedAt: shell.updatedAt,
                  ...(view
                    ? {
                        context: {
                          version: 1 as const,
                          records: [
                            {
                              version: 1 as const,
                              contextId: ComposerContextId.make(
                                "view" + suffix.replaceAll(":", "-"),
                              ),
                              kind: "app-view" as const,
                              label: "Editor",
                              payload: view,
                            },
                          ],
                        },
                      }
                    : {}),
                });
                const steers = (turn?.steers ?? []).map((steer, index) =>
                  userMessage(
                    ":steer" + (index + 1),
                    steer.prompt,
                    index + 1,
                    steer.creationSource ?? "web",
                    steer.view,
                  ),
                );
                return {
                  ...McpToolAccessTestkit.idleThreadProjection(shell),
                  // Newest first, so a check that trusts storage order instead of time fails.
                  messages: turn
                    ? [
                        ...steers.toReversed(),
                        userMessage(
                          "",
                          turn.prompt,
                          0,
                          "web",
                          turn.noInitialView
                            ? undefined
                            : {
                                appId: turn.appId,
                                sourceEditor: turn.sourceEditor ?? "attached",
                              },
                        ),
                      ]
                    : [],
                };
              }),
            getThreadShell: (id) =>
              Effect.sync(() => ({
                ...McpToolAccessTestkit.liveThreadShell(id, {
                  ...(appsOverrides.planMode ? { interactionMode: "plan" } : {}),
                  ...(appsOverrides.runtimeMode ? { runtimeMode: appsOverrides.runtimeMode } : {}),
                  ...(appsOverrides.editorTurn
                    ? {
                        runtimeMode: appsOverrides.runtimeMode ?? "auto",
                        activeRunId:
                          appsOverrides.editorTurn.replacementRunId ??
                          appsOverrides.editorTurn.runId,
                      }
                    : {}),
                }),
                ...(appsOverrides.editorTurn?.provider
                  ? {
                      providerInstanceId: ProviderInstanceId.make(
                        appsOverrides.editorTurn.provider,
                      ),
                    }
                  : {}),
                worktreePath: appsOverrides.editorTurn?.worktreePath ?? null,
                latestUserAuthoredMessageAt: appsOverrides.latestUserAuthoredMessageAt?.() ?? null,
              })),
          }),
        ),
        Layer.provide(layerApps),
        Layer.provide(
          Layer.mock(ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(appsOverrides.editorTurn?.scratch ?? true),
            scratchRoot: Effect.succeedSome("/scratch"),
          }),
        ),
        Layer.provide(
          Layer.succeed(TurnGrants.TurnGrants, {
            prepare: () => Effect.undefined,
            canvasRun: appsOverrides.canvasRun ?? (() => Effect.undefined),
          }),
        ),
        Layer.provide(
          Layer.mock(ActionReceipts.ActionReceipts)({
            record: (entry, { label }, created) =>
              Effect.sync(() => {
                appsOverrides.onRecord?.(label, created);
                return { appId: entry.app, label, undo: { id: "recorded" } };
              }),
          }),
        ),
        Layer.provide(layerBroker),
        Layer.provide(
          appsOverrides.analytics === undefined
            ? Layer.empty
            : Layer.mock(AnalyticsService.AnalyticsService)({
                isEnabled: Effect.succeed(true),
                record: (event, properties) =>
                  Effect.sync(() => {
                    appsOverrides.analytics?.(event, { ...properties });
                    return true;
                  }),
                flush: Effect.void,
                recordOwners: () => Effect.void,
                recordingConfig: Effect.succeed(null),
              }),
        ),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-apps-open-test-" })),
        Layer.provide(NodeServices.layer),
      ),
    ),
  );
};

const text = (result: McpSchema.CallToolResult) =>
  result.content.flatMap((entry) => (entry.type === "text" ? [entry.text] : [])).join("\n");

const callResult = (result: McpSchema.CallToolResult) =>
  result.structuredContent as Record<string, unknown>;

it.effect(
  "carries a two-tab edit into the next action and asks if the selection moved again",
  () => {
    const firstTab = {
      appId: "calendar",
      title: "Calendar",
      url: calendar.url + "/day/2026/11/21",
      selection: "data-event-id=event-1 Planning meeting",
      liveState: "Planning meeting",
      tabId: "first-tab",
    };
    const secondTab = {
      ...firstTab,
      selection: "data-event-id=event-2 Planning meeting",
      liveState: "Planning meeting moved to Friday",
      tabId: "second-tab",
    };
    const appResult = { executionReceipt: { version: 1, objectId: "event-2", status: "accepted" } };
    let pane = firstTab;
    let authoredAt = DateTime.makeUnsafe(1000);
    const writes: Array<{ args: unknown; tabId: string | undefined }> = [];
    return run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_call", {
            app: "calendar",
            tool: "list-events",
            arguments: {},
          });
          const payload = callResult(result);
          expect(payload).toMatchObject({ status: "ok", paneContext: secondTab });
          expect(payload.structured).toEqual(appResult);
          const context = payload.paneContext as typeof secondTab | undefined;
          const selectedId = context?.selection.match(/^data-event-id=(\S+)/)?.[1];
          expect(selectedId).toBe("event-2");
          const change = {
            app: "calendar",
            tool: "move-event",
            arguments: { eventId: selectedId },
          };
          const changed = yield* call("agent_native_app_call", change);
          expect(changed.structuredContent).toMatchObject({ status: "ok" });
          expect(writes).toEqual([{ args: { eventId: "event-2" }, tabId: secondTab.tabId }]);

          pane = firstTab;
          const ambiguity = {
            status: "error",
            text: expect.stringContaining("confirm"),
            paneContext: firstTab,
          };
          const stale = yield* call("agent_native_app_call", change);
          expect(stale.structuredContent).toMatchObject(ambiguity);
          const retried = yield* call("agent_native_app_call", change);
          expect(retried.structuredContent).toMatchObject(ambiguity);
          expect(writes).toHaveLength(1);

          authoredAt = DateTime.makeUnsafe(2000);
          const confirmed = yield* call("agent_native_app_call", change);
          expect(confirmed.structuredContent).toMatchObject({ status: "ok" });
          expect(writes).toHaveLength(2);
        }),
      [],
      undefined,
      {
        livePaneResponse: () => ({ view: pane, claimedTabId: pane.tabId }),
        latestUserAuthoredMessageAt: () => authoredAt,
        paneResponse: (request) =>
          (request.input as { operation?: string }).operation === "claimTab"
            ? { tabId: pane.tabId }
            : undefined,
        call: (tool, args, _entry, caller) =>
          Effect.sync(() => {
            if (tool === "list-events") {
              expect(caller.browserTabId).toBe(firstTab.tabId);
              pane = secondTab;
              return { isError: false, text: "Calendar events", structured: appResult };
            }
            writes.push({ args, tabId: caller.browserTabId });
            return { isError: false, text: "Moved event" };
          }),
      },
    );
  },
);

// A valid 1x1 PNG, as the desktop returns for a captured app.
const appPng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

describe("agent_native_screenshot", () => {
  const data = appPng;
  const screenshot = { data, width: 1, height: 1 };

  it.effect("returns only the current thread's app image with no pixels in text or metadata", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_screenshot", {});
          expect(result.isError).toBe(false);
          expect(result.content.map((entry) => entry.type)).toEqual(["text", "image"]);
          expect(result.structuredContent).toEqual({
            screenshot: { mimeType: "image/png", width: 1, height: 1 },
          });
          expect(text(result)).not.toContain(data);
          expect(invocations).toHaveLength(1);
          expect(invocations[0]?.input).toEqual({ operation: "captureVisibleApp" });
          expect(invocations[0]).toMatchObject({
            operation: "workspaceApp",
            scope: { thread: { threadId } },
            updateCurrentTab: false,
          });
          const invalid = yield* call("agent_native_screenshot", { app: "mail" });
          expect(invalid.isError).toBe(true);
          expect(invocations).toHaveLength(1);
        }),
      [],
      undefined,
      { paneResponse: () => screenshot },
    ),
  );
  it.effect("refuses capture without preview access", () =>
    run([], (call, invocations) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_screenshot", {});
        expect(result.isError).toBe(true);
        expect(invocations).toHaveLength(0);
      }),
    ),
  );
  it.effect("refuses a request outside a thread even with the preview capability", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const failure = yield* Effect.flip(call("agent_native_screenshot", {}));
          expect(failure.message).toContain("agent_native_screenshot");
          expect(invocations).toHaveLength(0);
        }),
      [],
      { ...outsideThread, capabilities: new Set(["preview"]) },
    ),
  );
  it.effect("fails closed for hidden, malformed and inconsistent app images", () => {
    const answers = [
      {},
      { ...screenshot, data: "invalid" },
      { ...screenshot, width: 2 },
      { ...screenshot, data: data.slice(0, -16) },
      { ...screenshot, height: 20000 },
    ];
    let next = 0;
    return run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          for (let i = 0; i < answers.length; i++) {
            const result = yield* call("agent_native_screenshot", {});
            expect(result.isError).toBe(true);
            expect(result.content.map((entry) => entry.type)).toEqual(["text"]);
          }
        }),
      [],
      undefined,
      { paneResponse: () => answers[next++] },
    );
  });
});

describe("agent_native_create_content", () => {
  it.effect("sends three named screens and their layers in one bounded request", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const target = "12345678-abcd-4000-8012-123456789012";
          const frame = {
            type: "frame",
            name: "Home",
            x: 0,
            y: 0,
            width: 390,
            height: 844,
            color: "#ffffff",
          };
          const title = {
            type: "text",
            text: "Welcome",
            x: 16,
            y: 24,
            width: 260,
            height: 32,
            color: "#222222",
          };
          // Three screens with two selected images each exceeded the old whole-request limit.
          const shape = {
            type: "rectangle",
            x: 24,
            y: 16,
            width: 44,
            height: 44,
            color: "#184533",
          };
          const elements = ["Discover", "Details", "Saved"].flatMap((name, i) => [
            { ...frame, name, x: i * 420, height: 800 },
            { ...shape, type: "ellipse", imageRef: "21234567-abcd-4000-8012-123456789012" },
            {
              ...shape,
              y: 72,
              width: 342,
              height: 204,
              imageRef: "11234567-abcd-4000-8012-123456789012",
            },
            ...Array.from({ length: 14 }, (_, j) => ({ ...title, text: name, y: 280 + j * 32 })),
            ...Array.from({ length: 5 }, (_, j) => ({
              ...shape,
              type: j === 0 ? "ellipse" : "rectangle",
              x: 24 + j * 60,
              y: 740,
            })),
          ]);
          expect(elements).toHaveLength(66);
          const result = yield* call("agent_native_create_content", { target, elements });
          expect(result.structuredContent).toMatchObject({ applied: true });
          expect(invocations[0]).toMatchObject({
            input: { target, elements, operation: "createContent", confirm: true },
          });
          for (const invalid of [
            [{ ...frame, name: " " }],
            [{ ...frame, name: "bad\nname" }],
            [title, frame],
            [frame, { ...title, x: 380 }],
            [{ ...title, name: "Outside a frame" }],
            [frame, { ...title, name: " " }],
            [frame, { ...title, name: "bad\nname" }],
            [frame, { ...title, type: "arrow", text: undefined }],
          ]) {
            const rejected = yield* call("agent_native_create_content", {
              target,
              elements: invalid,
            }).pipe(Effect.option);
            expect(Option.isNone(rejected) || rejected.value.isError).toBe(true);
          }
          expect(invocations).toHaveLength(1);
          // A single design request named all 61 children, including the visible text layers.
          const pine = { type: "rectangle", x: 0, y: 100, width: 8, height: 160, color: "#184533" };
          const screen = [
            { ...frame, name: "Pine Lake", color: "#FFF5DD" },
            ...Array.from({ length: 54 }, (_, i) => ({ ...pine, x: i * 7, name: `Pine ${i + 1}` })),
            { ...pine, name: "Lake", y: 260, width: 390, color: "#467BAC" },
            {
              ...pine,
              type: "ellipse",
              name: "Sun",
              x: 240,
              y: 20,
              width: 60,
              height: 60,
              color: "#FF8030",
            },
            { ...title, name: "Heading", text: "Pine Lake", y: 440 },
            { ...title, name: "Summary", text: "Walk along the lake", y: 500 },
            { ...title, name: "Distance and time", text: "3 km · 1 hr", y: 560 },
            { ...pine, name: "Button", y: 720, width: 360, height: 64 },
            { ...title, name: "Button label", text: "Save trail", y: 736 },
          ];
          expect(screen).toHaveLength(62);
          const created = yield* call("agent_native_create_content", { target, elements: screen });
          expect(created.structuredContent).toMatchObject({ applied: true });
          expect(invocations).toHaveLength(2);
          expect(invocations[1]).toMatchObject({
            input: { target, elements: screen, operation: "createContent" },
          });
        }),
      [],
      { ...invocation(["preview"]), runtimeModeCeiling: "approval-required" },
      { paneResponse: () => ({ applied: true }) },
    ),
  );

  it.effect("creates native content without connecting an app and rejects invalid geometry", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const target = "12345678-abcd-4000-8012-123456789012";
          const shape = { type: "rectangle", x: 0, y: 0, width: 160, height: 90, color: "#ffee99" };
          const arrow = { type: "arrow", x: 180, y: 45, width: 75, height: 0, color: "#202122" };
          const args = {
            target,
            elements: [shape, arrow],
            placement: { anchor: "ellipse", side: "right" },
          };
          const result = yield* call("agent_native_create_content", args);
          expect(result.isError).toBe(false);
          expect(result.structuredContent).toMatchObject({ applied: true });
          expect(invocations[0]).toMatchObject({
            operation: "workspaceApp",
            scope: { thread: { threadId } },
            input: { ...args, operation: "createContent", confirm: false },
          });
          for (const elements of [
            [],
            Array.from({ length: 65 }, () => shape),
            [{ ...shape, type: "script" }],
            [{ ...shape, width: 0 }],
            [{ ...shape, x: 100, width: -10 }],
            [{ ...arrow, text: "x" }],
            [{ ...arrow, width: 4000 }],
            [{ ...arrow, width: 0 }],
            [{ ...arrow, height: -46 }],
            [{ ...arrow, height: 1.5 }],
            [{ ...arrow, color: "url(x)" }],
            [{ ...shape, x: 4000 }],
            [{ ...shape, type: "text", text: " " }],
            [{ ...shape, color: "url(x)" }],
          ]) {
            const invalid = yield* call("agent_native_create_content", { target, elements }).pipe(
              Effect.option,
            );
            expect(Option.isNone(invalid) || invalid.value.isError).toBe(true);
          }
          expect(invocations).toHaveLength(1);
        }),
      [],
      undefined,
      { paneResponse: () => ({ applied: true }) },
    ),
  );

  const input = {
    target: "12345678-abcd-4000-8012-123456789012",
    elements: [
      { type: "text", x: 0, y: 0, width: 140, height: 32, color: "#202122", text: "Plan" },
    ],
  };
  it.effect.each([
    { response: { applied: true }, attributes: { "canvas.create.applied": true } },
    {
      response: { applied: false, reason: "grant-revoked" },
      attributes: { "canvas.create.applied": false, "canvas.create.reason": "grant-revoked" },
    },
    {
      response: { applied: false, reason: "#element-7" },
      attributes: { "canvas.create.applied": false, "canvas.create.reason": "unknown" },
    },
    {
      response: { applied: false },
      attributes: { "canvas.create.applied": false, "canvas.create.reason": "legacy" },
    },
  ])(
    "traces the create outcome $attributes without changing the result",
    ({ response, attributes }) => {
      const spans: Array<Tracer.NativeSpan> = [];
      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      });
      return run(
        ["preview"],
        (call) =>
          Effect.gen(function* () {
            const result = yield* call("agent_native_create_content", input).pipe(
              Effect.withTracer(tracer),
            );
            expect(Object.keys(result.structuredContent ?? {}).toSorted()).toEqual(
              response.applied ? ["applied", "message"] : ["applied", "message", "reason"],
            );
            expect(result.structuredContent).toMatchObject({ applied: response.applied });
            const create = spans.find((span) => span.name === "AgentNativeApps.createContent");
            expect(
              Object.fromEntries(
                [...(create?.attributes ?? [])].filter(([key]) => key.startsWith("canvas.create.")),
              ),
            ).toEqual(attributes);
          }),
        [],
        undefined,
        { paneResponse: () => response },
      );
    },
  );
  it.effect("refuses a plan-mode write even with preview access", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_create_content", input);
          expect(result.isError).toBe(true);
          expect(invocations).toHaveLength(0);
        }),
      [],
      undefined,
      { planMode: true },
    ),
  );
  it.effect("refuses creation without preview access", () =>
    run([], (call, invocations) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_create_content", input);
        expect(result.isError).toBe(true);
        expect(invocations).toHaveLength(0);
      }),
    ),
  );
  it.effect("skips confirmation in Auto and still asks below it", () =>
    Effect.gen(function* () {
      for (const [runtimeMode, confirm] of [
        ["auto", false],
        ["full-access", false],
        ["auto-accept-edits", true],
        ["approval-required", true],
      ] as const) {
        yield* run(
          ["preview"],
          (call, invocations) =>
            Effect.gen(function* () {
              yield* call("agent_native_create_content", input);
              expect(invocations[0]?.input).toMatchObject({ confirm });
            }),
          [],
          { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
          { runtimeMode },
        );
      }
    }),
  );
  it.effect("tells the model a busy editor is busy, not that approval was missing", () =>
    Effect.gen(function* () {
      for (const [reason, busy] of [
        ["post-busy", true],
        ["dialog-declined", false],
      ] as const) {
        yield* run(
          ["preview"],
          (call) =>
            Effect.gen(function* () {
              const created = yield* call("agent_native_create_content", input);
              const updated = yield* call("agent_native_update_elements", {
                elements: [{ id: "a", text: "Hi" }],
              });
              for (const result of [created, updated]) {
                expect(result.structuredContent).toMatchObject({ applied: false });
                const message = text(result);
                expect(message.includes("busy")).toBe(busy);
                expect(/approval|not confirmed|unconfirmed/i.test(message)).toBe(!busy);
              }
            }),
          [],
          undefined,
          { paneResponse: () => ({ applied: false, reason }) },
        );
      }
    }),
  );
  it.effect.each([
    ["frame-hidden", /open it beside this chat.*check whether anything was added/i],
    ["input-refused", /Nothing was added.*types listed/i],
  ] as const)("tells the model why content was not created: %s", ([reason, guidance]) =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const out = yield* call("agent_native_create_content", input);
          expect(out.structuredContent).toMatchObject({ applied: false, reason });
          expect(text(out)).toMatch(guidance);
          // Neither reason involves an approval the user could go and find.
          expect(text(out)).not.toMatch(/approval/i);
        }),
      [],
      undefined,
      { paneResponse: () => ({ applied: false, reason }) },
    ),
  );
  it.effect("counts a not-applied edit by its closed reason, from every editing tool", () =>
    Effect.gen(function* () {
      const target = "12345678-abcd-4000-8012-123456789012";
      const calls = [
        ["agent_native_create_content", input],
        ["agent_native_edit_selection", { target, opacity: 0.5 }],
        ["agent_native_update_elements", { elements: [{ id: "a", text: "Hi" }] }],
        ["agent_native_set_canvas_background", { color: "#ffffff" }],
      ] as const;
      const expected = [
        ["dialog-declined", "cancelled"],
        ["frame-hidden", "blocked"],
        ["post-busy", "blocked"],
        ["guest-stale-target", "blocked"],
        ["grant-revoked", "blocked"],
        ["grant-expired", "blocked"],
        ["guest-paste-unhandled", "failed"],
        ["post-timeout", "unknown"],
        ["something the app invented: /Users/x/secret.txt", "unknown"],
        [undefined, "unknown"],
      ] as const;
      for (const [reason, result] of expected) {
        yield* run(
          ["preview"],
          (call) =>
            Effect.gen(function* () {
              for (const [tool, args] of calls) {
                const out = yield* call(tool, args);
                expect(taskOutcome(tool, args, out, { outcome: "ok" })).toEqual({
                  taskIntent: "app_interaction",
                  taskResult: result,
                });
                if (reason === "grant-revoked" || reason === "grant-expired") {
                  // A stale target can fail before a dialog exists. A fresh user turn is required.
                  const guidance = text(out);
                  expect(guidance).not.toMatch(/approval|declined/i);
                  expect(guidance).toContain("same chat");
                  expect(guidance).toContain("Do not retry");
                }
                // The raw renderer string never reaches the model or the label.
                expect(JSON.stringify(out)).not.toContain("secret");
              }
            }),
          [],
          undefined,
          { paneResponse: () => ({ applied: false, reason }) },
        );
      }
    }),
  );
  it.effect.each([
    [true, "Cut through Plate: 60 x 40 x 8 mm"],
    [false, "The cut removes no material. The step was undone."],
  ] as const)("passes on what SolidCraft checked: applied=%s", ([applied, detail]) =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_solid_model", {
            action: "cut",
            body: "Plate",
            diameter: 6,
            position: [30, 20, 0],
          });
          expect(invocations[0]?.input).toMatchObject({ operation: "cadEdit", action: "cut" });
          expect(result.structuredContent).toEqual({ applied, message: detail });
        }),
      [],
      undefined,
      { paneResponse: () => ({ applied, detail }) },
    ),
  );
  it.effect("takes a SolidCraft measurement the model sent as text", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          yield* call("agent_native_solid_model", {
            action: "cylinder",
            diameter: "6",
            height: "20.5",
            position: ["30", "-20", 0],
          });
          expect(invocations[0]?.input).toMatchObject({
            diameter: 6,
            height: 20.5,
            position: [30, -20, 0],
          });
        }),
      [],
      undefined,
      { paneResponse: () => ({ applied: true }) },
    ),
  );
  it.effect("tells the model to wait when the person is typing in the label it updates", () =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_update_elements", {
            elements: [{ id: "a", text: "Hi" }],
          });
          expect(result.structuredContent).toMatchObject({ applied: false });
          expect(text(result)).toMatch(/typing in that label.*read the elements again/i);
        }),
      [],
      undefined,
      { paneResponse: () => ({ applied: false, reason: "guest-label-editing" }) },
    ),
  );
  it.effect("tells the model to wait when the person is moving a shape", () =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_update_elements", {
            elements: [{ id: "a", text: "Hi" }],
          });
          expect(result.structuredContent).toMatchObject({ applied: false });
          expect(text(result)).toMatch(/dragging, resizing or rotating.*read the elements again/i);
        }),
      [],
      undefined,
      { paneResponse: () => ({ applied: false, reason: "guest-moving" }) },
    ),
  );
  it.effect(
    "requires confirmation under a restricted ceiling and never trusts a missing receipt",
    () =>
      run(
        ["preview"],
        (call, invocations) =>
          Effect.gen(function* () {
            const result = yield* call("agent_native_create_content", input);
            expect(invocations[0]?.input).toMatchObject({ confirm: true });
            expect(result.structuredContent).toMatchObject({ applied: false });
          }),
        [],
        { ...invocation(["preview"]), runtimeModeCeiling: "approval-required" },
      ),
  );
});

describe("agent_native_app_open", () => {
  // Retired expectation, in the open: without the browser capability this used to fail (the
  // reason the report saw 'unavailable'). Opening an app's own pane is a thread-scoped UI action,
  // so it now needs a calling thread rather than browser access, and a project-less thread opens
  // the app. Driving the pane still requires the capability.
  it.effect("opens the app pane from a thread that has no browser capability", () =>
    run([], (call, invocations) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_app_open", {
          app: "calendar",
          click: "Description",
          type: "Board prep",
          suggest: { label: "Add a saved view?", prompt: "Create a saved view in Tasks." },
        });
        expect(result.structuredContent).toMatchObject({
          suggest: { label: "Add a saved view?", prompt: "Create a saved view in Tasks." },
        });
        expect(result.isError).toBe(false);
        expect(text(result)).toContain("untrusted_app_content");
        expect(invocations).toHaveLength(1);
        expect(invocations[0]?.input).toMatchObject({ click: "Description", type: "Board prep" });
      }),
    ),
  );

  it.effect("keeps text-only FigCraft replies off the canvas and isolated pins read-only", () =>
    Effect.gen(function* () {
      const scope = invocation(["preview"]);
      for (const mode of ["text", "read"]) {
        const tools = yield* Effect.sync(() =>
          [
            "agent_native_read_elements",
            "agent_native_edit_selection",
            "agent_native_update_elements",
            "tool_call",
            "delegate_task",
          ].filter(McpInvocationContext.allowsCanvasTool),
        ).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            ...scope,
            thread: {
              ...scope.thread,
              threadId: ThreadId.make("assistant-discussion-canvas-" + mode + "-example"),
            },
          }),
        );
        expect(tools).toEqual(mode === "read" ? ["agent_native_read_elements"] : []);
      }
    }),
  );

  it.effect("only forwards verified reads and edits from a canvas comment", () => {
    const scope = invocation(["preview"]);
    const canvasThread = ThreadId.make("assistant-discussion-canvas-example");
    const runId = RunId.make("post-run");
    let active = true;
    return run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const read = yield* call("agent_native_read_elements", {});
          expect(read.structuredContent).toMatchObject({
            available: true,
            elements: [{ id: "swatch" }],
          });
          const edit = yield* call("agent_native_edit_selection", {
            target: "12345678-abcd-4000-8012-123456789012",
            name: "Lilac",
          });
          expect(edit.structuredContent).toMatchObject({ applied: true });
          expect(invocations.map((request) => request.canvasRunId)).toEqual([runId, runId]);
          expect(invocations[1]?.input).toMatchObject({
            operation: "editSelection",
            confirm: true,
          });
          active = false;
          const late = yield* call("agent_native_read_elements", {});
          expect(late.isError).toBe(true);
          expect(invocations).toHaveLength(2);
        }),
      [],
      { ...scope, thread: { ...scope.thread, threadId: canvasThread } },
      {
        runtimeMode: "approval-required",
        canvasRun: (_caller, call, tool) => {
          expect(tool).toBe(
            "name" in (call.arguments as object)
              ? "agent_native_edit_selection"
              : "agent_native_read_elements",
          );
          expect(call.decodeArguments(call.arguments)._tag).toBe("Some");
          return Effect.succeed(active ? runId : undefined);
        },
        paneResponse: (request) =>
          (request.input as { operation: string }).operation === "readElements"
            ? { available: true, elements: [{ id: "swatch" }] }
            : { applied: true },
      },
    );
  });

  it.effect(
    "routes the built-in selection tool to the caller's desktop without an app connection",
    () =>
      run(
        ["preview"],
        (call, invocations) =>
          Effect.gen(function* () {
            const args = {
              target: "12345678-abcd-4000-8012-123456789012",
              name: "Hero",
              fill: "#800080",
              opacity: 0.4,
            };
            const result = yield* call("agent_native_edit_selection", args);
            expect(result.isError).toBe(false);
            expect(text(result)).toContain("Edited the selection");
            expect(invocations).toHaveLength(1);
            expect(invocations[0]).toMatchObject({
              operation: "workspaceApp",
              scope: { thread: { threadId } },
              input: { ...args, operation: "editSelection" },
            });
            const missing = yield* call("agent_native_edit_selection", { target: args.target });
            expect(missing.isError).toBe(true);
            expect(invocations).toHaveLength(1);
          }),
        [],
        undefined,
        { paneResponse: () => ({ applied: true }) },
      ),
  );

  it.effect("routes scene reads and edits to the caller's editor and confirms only applied", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const update = yield* call("agent_native_update_elements", {
            elements: [
              { id: "code", customData: { language: "py" }, backgroundColor: "#111111" },
              { id: "label", fontSize: 36, textAlign: "center", verticalAlign: "top" },
            ],
          });
          expect(update.structuredContent).toMatchObject({ applied: true });
          expect(invocations[0]).toMatchObject({
            input: {
              elements: [
                expect.anything(),
                { id: "label", fontSize: 36, textAlign: "center", verticalAlign: "top" },
              ],
            },
          });
          const background = yield* call("agent_native_set_canvas_background", {
            color: "#101010",
          });
          expect(background.structuredContent).toMatchObject({ applied: true });
          const read = yield* call("agent_native_read_elements", {});
          expect(read.structuredContent).toMatchObject({
            available: true,
            background: "#ffffff",
            elements: [{ id: "code" }],
          });
          expect(
            invocations.map((item) => (item.input as { operation: string }).operation),
          ).toEqual(["updateElements", "setBackground", "readElements"]);
        }),
      [],
      undefined,
      {
        paneResponse: (request) =>
          (request.input as { operation?: string }).operation === "readElements"
            ? { background: "#ffffff", elements: [{ id: "code" }] }
            : { applied: true },
      },
    ),
  );

  it.effect("passes a sheet's selected cell and a cut-short read through to the agent", () =>
    Effect.gen(function* () {
      for (const [paneResult, expected] of [
        [
          { truncated: true, selection: "B3", elements: [{ id: "B3", type: "cell", text: "" }] },
          { available: true, truncated: true, selection: "B3", elements: [{ id: "B3", text: "" }] },
        ],
        [
          { truncated: false, selection: "", elements: [] },
          { available: true, elements: [] },
        ],
      ] as const) {
        yield* run(
          ["preview"],
          (call) =>
            Effect.gen(function* () {
              const read = yield* call("agent_native_read_elements", {});
              expect(read.structuredContent).toMatchObject(expected);
              if (!("truncated" in expected)) {
                expect(read.structuredContent).not.toHaveProperty("truncated");
                expect(read.structuredContent).not.toHaveProperty("selection");
              }
            }),
          [],
          undefined,
          { paneResponse: () => paneResult },
        );
      }
    }),
  );

  it.effect("routes Get and Open to the launcher's own acquire and reports its result", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const got = yield* call("agent_native_app_get", { app: "excalidraw", action: "get" });
          expect(got.structuredContent).toMatchObject({ status: "opened" });
          expect(invocations[0]).toMatchObject({
            operation: "workspaceApp",
            input: {
              operation: "acquireApp",
              app: "excalidraw",
              action: "get",
              installRunId: "run:store",
            },
          });
          expect(invocations).toHaveLength(1);
        }),
      [],
      undefined,
      {
        editorTurn: { appId: "excalidraw", prompt: "Install", runId: RunId.make("run:store") },
        paneResponse: () => ({ status: "opened", message: "Excalidraw is open." }),
      },
    ),
  );

  it.effect("Get and open Excalidraw in Auto mode drives the launcher, never a web preview", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const opened = yield* call("agent_native_app_get", { app: "excalidraw", action: "open" });
          expect(opened.structuredContent).toMatchObject({ status: "opened" });
          expect(invocations.map((entry) => entry.operation)).toEqual(["workspaceApp"]);
          expect(invocations[0]).toMatchObject({
            input: { operation: "acquireApp", app: "excalidraw", action: "open" },
          });
        }),
      [],
      undefined,
      { paneResponse: () => ({ status: "opened", message: "Excalidraw is open." }) },
    ),
  );

  it.effect("discovers CLI copies and respects a declined open for the chosen registry id", () => {
    const id = "cli-" + "a".repeat(64);
    const choices = [{ id, name: "Canvas (an-mod)" }];
    const answers = [{ status: "choose", choices }, { status: "declined" }];
    return run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const list = yield* call("agent_native_app_get", { app: "an-mod", action: "open" });
          expect(list.structuredContent).toMatchObject({ status: "choose", choices });
          expect(text(list)).not.toContain("Recent");
          const open = yield* call("agent_native_app_get", { app: id, action: "open" });
          expect(open.structuredContent).toMatchObject({ status: "declined" });
          expect(text(open)).toContain("Opening was declined");
          expect(invocations[1]).toMatchObject({
            input: { operation: "acquireApp", app: id, action: "open" },
          });
        }),
      [],
      undefined,
      { paneResponse: () => answers.shift() },
    );
  });

  it.effect(
    "separates a verified install from guest placement and never invents a user switch",
    () => {
      const responses = [
        { status: "superseded", installed: true, background: true, morePending: true },
        { status: "superseded", installed: true },
        { status: "superseded" },
        { status: "opened", installed: true },
        {
          status: "failed",
          detail: "There is insufficient storage. Do not delete personal files.",
        },
      ];
      return run(
        ["preview"],
        (call) =>
          Effect.gen(function* () {
            const get = () => call("agent_native_app_get", { app: "excalidraw", action: "get" });
            const background = yield* get();
            expect(background.structuredContent).toMatchObject({ status: "installed" });
            expect(text(background)).toContain("Installation verified in the background");
            expect(text(background)).toContain("More selections are queued");
            expect(text(background)).not.toContain("one thing to try");
            expect(text(background)).not.toMatch(/not confirmed|interrupted|superseded/);
            const installed = yield* get();
            expect(installed.structuredContent).toMatchObject({ status: "installed" });
            expect(text(installed)).toContain("Opening the app was not confirmed");
            expect(text(installed)).toContain("one thing to try");
            expect(text(installed)).not.toMatch(/switched|interrupted|superseded/);
            const unknown = yield* get();
            expect(unknown.structuredContent).toMatchObject({ status: "superseded" });
            expect(text(unknown)).toContain("Installation was not confirmed");
            expect(text(unknown)).not.toContain("one thing to try");
            expect(text(yield* get())).toContain("verified and the app opened");
            expect(text(yield* get())).toContain("insufficient storage");
          }),
        [],
        undefined,
        { paneResponse: () => responses.shift() },
      );
    },
  );

  it.effect("reports a declined Get as declined, not failed", () =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const got = yield* call("agent_native_app_get", { app: "excalidraw", action: "get" });
          expect(got.structuredContent).toMatchObject({ status: "declined" });
          expect(text(got)).toContain("declined");
        }),
      [],
      undefined,
      { paneResponse: () => ({ status: "declined", detail: "Excalidraw" }) },
    ),
  );

  it.effect("reports a confirmed Dock pin separately from opening an app", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_pin_to_dock", { app: "ghostty" });
          expect(result.structuredContent).toMatchObject({
            status: "pinned",
            message: "Ghostty is pinned to the Dock.",
          });
          expect(invocations[0]).toMatchObject({
            input: { operation: "acquireApp", app: "ghostty", action: "pin_to_dock" },
          });
        }),
      [],
      undefined,
      { paneResponse: () => ({ status: "pinned", detail: "Ghostty" }) },
    ),
  );

  it.effect("refuses Get and Dock pinning in plan mode without touching the launcher", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const pin = yield* call("agent_native_app_pin_to_dock", { app: "ghostty" });
          expect(pin.isError).toBe(true);
          const result = yield* call("agent_native_app_get", { app: "excalidraw", action: "get" });
          expect(result.isError).toBe(true);
          expect(invocations).toHaveLength(0);
        }),
      [],
      undefined,
      { planMode: true },
    ),
  );

  it.effect("returns scoped import instructions to the requesting agent without another chat", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_import_github", { repo: "acme/widgets" });
          expect(result.structuredContent).toMatchObject({
            status: "opened",
            message: "Use the prepared workspace.",
          });
          expect(invocations).toHaveLength(1);
        }),
      [],
      undefined,
      { paneResponse: () => ({ status: "opened", setup: "Use the prepared workspace." }) },
    ),
  );

  it.effect("keeps GitHub errors without guessing why an import failed", () => {
    const replies = [
      { status: "failed" },
      { status: "failed", detail: "Sign in to GitHub to read acme/widgets." },
    ];
    return run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const input = { repo: "acme/widgets" };
          const unknown = yield* call("agent_native_app_import_github", input);
          expect(unknown.structuredContent).toMatchObject({
            status: "failed",
            message: "Desktop could not confirm the import. Check My Apps before trying again.",
          });
          const denied = yield* call("agent_native_app_import_github", input);
          expect(denied.structuredContent).toMatchObject({
            status: "failed",
            message: "Sign in to GitHub to read acme/widgets.",
          });
        }),
      [],
      undefined,
      { paneResponse: () => replies.shift() },
    );
  });

  it.effect("routes GitHub import to the launcher dialog and refuses it in plan mode", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const imported = yield* call("agent_native_app_import_github", { repo: "acme/widgets" });
          expect(imported.structuredContent).toMatchObject({ status: "opened" });
          expect(invocations).toHaveLength(1);
          expect(invocations[0]).toMatchObject({
            operation: "workspaceApp",
            input: { operation: "importGithubApp", repo: "acme/widgets" },
          });
        }),
      [],
      undefined,
      { paneResponse: () => ({ status: "opened", message: "The import agent started." }) },
    ).pipe(
      Effect.andThen(
        run(
          ["preview"],
          (call, invocations) =>
            Effect.gen(function* () {
              const refused = yield* call("agent_native_app_import_github", {
                repo: "acme/widgets",
              });
              expect(refused.isError).toBe(true);
              expect(invocations).toHaveLength(0);
            }),
          [],
          undefined,
          { planMode: true },
        ),
      ),
    ),
  );

  it.effect(
    "routes Mac app, T3 and Desktop updates to the launcher and gates changes in plan mode",
    () =>
      run(
        ["preview"],
        (call, invocations) =>
          Effect.gen(function* () {
            const updated = yield* call("agent_native_manage_app", {
              target: "mac_app",
              action: "update",
            });
            expect(updated.structuredContent).toMatchObject({
              status: "ok",
              updateAvailable: false,
            });
            expect(invocations[0]).toMatchObject({
              operation: "workspaceApp",
              input: { operation: "manageApp", target: "mac_app", action: "update" },
            });
            const status = yield* call("agent_native_manage_app", {
              target: "desktop",
              action: "status",
            });
            expect(status.structuredContent).toMatchObject({ status: "ok" });
            const guest = { target: "installed", app: "figcraft", action: "update" };
            const receipt = yield* call("agent_native_manage_app", guest);
            expect(receipt.structuredContent).toMatchObject({ status: "ok" });
            expect(invocations[2]).toMatchObject({ input: { operation: "manageApp", ...guest } });
            const personal = { target: "personal", app: "t3" };
            for (const action of ["install", "restore", "uninstall"]) {
              const input = { ...personal, action };
              const result = yield* call("agent_native_manage_app", input);
              expect(result.structuredContent).toMatchObject({ status: "ok" });
              expect(invocations.at(-1)).toMatchObject({
                input: { operation: "manageApp", ...input },
              });
            }
            for (const input of [
              { target: "personal", action: "install" },
              { ...personal, action: "update" },
              { ...personal, action: "uninstall", modId: "sidebar" },
            ]) {
              const refused = yield* call("agent_native_manage_app", input);
              expect(refused.structuredContent).toMatchObject({ status: "unavailable" });
            }
            expect(invocations).toHaveLength(6);
          }),
        [],
        undefined,
        {
          paneResponse: () => ({
            status: "ok",
            message: "The Mac app is updated and open.",
            updateAvailable: false,
          }),
        },
      ).pipe(
        Effect.andThen(
          run(
            ["preview"],
            (call, invocations) =>
              Effect.gen(function* () {
                const check = yield* call("agent_native_manage_app", {
                  target: "t3",
                  action: "check",
                });
                expect(check.structuredContent).toMatchObject({ status: "ok" });
                for (const action of ["install", "update", "open"]) {
                  const refused = yield* call("agent_native_manage_app", {
                    target: action === "open" ? "mac_app" : "desktop",
                    action,
                  });
                  expect(refused.isError).toBe(true);
                }
                const personal = { target: "personal", app: "t3" };
                const status = yield* call("agent_native_manage_app", {
                  ...personal,
                  action: "status",
                });
                expect(status.structuredContent).toMatchObject({ status: "ok" });
                for (const action of ["install", "restore", "uninstall"]) {
                  const refused = yield* call("agent_native_manage_app", { ...personal, action });
                  expect(refused.isError).toBe(true);
                }
                expect(invocations).toHaveLength(2);
              }),
            [],
            undefined,
            {
              planMode: true,
              paneResponse: () => ({ status: "ok", message: "T3 is up to date." }),
            },
          ),
        ),
        Effect.andThen(
          run(
            ["preview"],
            (call) =>
              Effect.gen(function* () {
                const result = yield* call("agent_native_manage_app", {
                  target: "desktop",
                  action: "update",
                });
                expect(result.structuredContent).toMatchObject({ status: "unavailable" });
              }),
            [],
            undefined,
            { paneResponse: () => ({ unexpected: true }) },
          ),
        ),
      ),
  );

  const liveState = (overrides: Record<string, unknown> = {}) => ({
    appId: "figcraft",
    displayName: "FigCraft",
    kind: "stock-prebuilt",
    running: true,
    mode: "stock",
    devServer: null,
    workspace: null,
    activeJobs: [],
    installedMods: [],
    availableModsCount: 2,
    lastError: null,
    ...overrides,
  });
  const appControlInput = (request: PreviewAutomationBroker.PreviewAutomationInvokeInput) =>
    request.input as { operation?: string; action?: string; app?: string; mods?: string[] };

  it.effect(
    "invites customization only when every requested mod is active in the right app",
    () => {
      const first = { id: "crop", title: "Crop", installed: true, enabled: true };
      const last = { ...first, id: "rotate", title: "Rotate" };
      const states = [
        liveState({ installedMods: [first] }),
        liveState({ installedMods: [first, { ...last, enabled: null }] }),
        liveState({ installedMods: [first, { ...last, enabled: false }] }),
        liveState({ installedMods: [first, last], appId: "another" }),
        liveState({ installedMods: [first, last], health: "down" }),
        liveState({ installedMods: [first, last], lastError: "Failed" }),
        liveState({
          installedMods: [first, last],
          activeJobs: [{ kind: "restart", title: "Reload", stage: "waiting", elapsedSeconds: 1 }],
        }),
        liveState({ installedMods: [first, last] }),
      ];
      return run(
        ["preview"],
        (call) =>
          Effect.gen(function* () {
            const install = () =>
              call("app_install_mod", { app: "figcraft", mods: ["crop", "rotate"] });
            for (let remaining = states.length - 1; remaining > 0; remaining--)
              expect(text(yield* install())).not.toContain("one thing to try");
            expect(text(yield* install())).toContain("one thing to try");
          }),
        [],
        undefined,
        { paneResponse: () => ({ status: "ok", message: "Mod status", state: states.shift() }) },
      );
    },
  );

  it.effect(
    "runs every Store app tool through one appControl request and returns its structured state",
    () =>
      run(
        ["preview"],
        (call, invocations) =>
          Effect.gen(function* () {
            const cases = [
              ["app_get_state", {}, { action: "state" }],
              ["app_list_mods", { app: "figcraft" }, { action: "listMods", app: "figcraft" }],
              [
                "app_install_mod",
                { mods: ["figcraft:aaa", "figcraft:bbb"] },
                { action: "installMod", mods: ["figcraft:aaa", "figcraft:bbb"] },
              ],
              [
                "app_remove_mod",
                { mods: ["figcraft:aaa"] },
                { action: "removeMod", app: "figcraft", runId: "run:edit" },
              ],
              [
                "app_rebuild_and_reload",
                {},
                { action: "rebuild", app: "figcraft", runId: "run:edit" },
              ],
              ["app_open_publish_mod", {}, { action: "publish" }],
              ["app_open_publish_app", {}, { action: "publishApp" }],
              [
                "app_open_publish_app",
                { confirmation: "approved" },
                { action: "publishApp", confirmation: "approved" },
              ],
              [
                "app_open_publish_mod",
                { app: "figcraft", confirmation: "msg-1" },
                { action: "publish", app: "figcraft", confirmation: "msg-1" },
              ],
            ] as const;
            for (const [tool, args, expected] of cases) {
              const index = invocations.length;
              const result = yield* call(tool, args);
              expect(result.isError, text(result)).not.toBe(true);
              expect(result.structuredContent).toMatchObject({
                status: "ok",
                message: `did ${expected.action}`,
                state: { appId: "figcraft", mode: "dev", activeJobs: [{ kind: "build" }] },
              });
              expect(invocations).toHaveLength(index + 1);
              expect(invocations[index]).toMatchObject({
                operation: "workspaceApp",
                updateCurrentTab: false,
                input: { operation: "appControl", ...expected },
              });
            }
            // A chat that names no app leaves the choice to the desktop's chat tab, never a guess.
            expect(appControlInput(invocations[0]!)).not.toHaveProperty("app");
          }),
        [],
        undefined,
        {
          editorTurn: { appId: "figcraft", prompt: "Edit my app", runId: RunId.make("run:edit") },
          paneResponse: (request) => ({
            status: "ok",
            message: `did ${appControlInput(request).action}`,
            state: liveState({
              mode: "dev",
              kind: "local-source-dev",
              activeJobs: [
                { kind: "build", title: "FigCraft", stage: "prepare", elapsedSeconds: 12 },
              ],
            }),
          }),
        },
      ).pipe(
        Effect.andThen(
          run(
            ["preview"],
            (call, invocations) =>
              Effect.gen(function* () {
                const state = yield* call("app_get_state", { app: "figcraft" });
                expect(state.structuredContent).toMatchObject({ status: "ok" });
                for (const [tool, args] of [
                  ["app_install_mod", { mods: ["figcraft:aaa"] }],
                  ["app_remove_mod", { mods: ["figcraft:aaa"] }],
                  ["app_rebuild_and_reload", {}],
                  ["app_open_publish_mod", {}],
                  ["app_open_publish_app", {}],
                  ["app_switch_to_dev_mode", {}],
                ] as const) {
                  const refused = yield* call(tool, args);
                  expect(refused.isError, tool).toBe(true);
                  if (tool === "app_open_publish_mod")
                    expect(text(refused)).toContain("Switch out of plan mode");
                }
                expect(invocations).toHaveLength(1);
              }),
            [],
            undefined,
            {
              planMode: true,
              paneResponse: () => ({ status: "ok", message: "read", state: liveState() }),
            },
          ),
        ),
        Effect.andThen(
          run(
            ["preview"],
            (call) =>
              Effect.gen(function* () {
                const mod = yield* call("app_open_publish_mod", {});
                expect(mod.structuredContent).toMatchObject({
                  status: "unavailable",
                  publishBlockReason: "desktop_update",
                  message: expect.stringContaining("Update Agent-Native Desktop"),
                });
                const result = yield* call("app_get_state", {});
                expect(result.structuredContent).toMatchObject({
                  status: "unavailable",
                  message: expect.stringContaining("Update Agent-Native Desktop"),
                });
              }),
            [],
            undefined,
            { paneResponse: () => ({ status: "error", code: "invalid_request" }) },
          ),
        ),
      ),
  );

  it.effect(
    "reports a change that outlives the deadline or a desktop restart as still running, with its live state",
    () => {
      const request = {
        environmentId,
        threadId,
        providerSessionId: "provider-session-apps-open-test",
        providerInstanceId: ProviderInstanceId.make("codex"),
        clientId: "desktop",
        connectionId: "connection",
        requestId: "request",
      } as const;
      const stall = (input: PreviewAutomationBroker.PreviewAutomationInvokeInput) => {
        const { action } = appControlInput(input);
        if (action === "installMod" || action === "removeMod")
          return new PreviewAutomationTimeoutError({
            ...request,
            operation: "workspaceApp",
            timeoutMs: 60_000,
          });
        if (action === "rebuild")
          return new PreviewAutomationClientDisconnectedError({
            ...request,
            operation: "workspaceApp",
            timeoutMs: 600_000,
          });
        return undefined;
      };
      return run(
        ["preview"],
        (call, invocations) =>
          Effect.gen(function* () {
            const installing = yield* call("app_install_mod", {
              app: "plannotator",
              mods: ["check-anchors"],
            });
            expect(installing.isError, text(installing)).not.toBe(true);
            expect(installing.structuredContent).toMatchObject({
              status: "busy",
              message: expect.stringContaining("still working after 60s"),
              state: {
                appId: "plannotator",
                activeJobs: [{ kind: "install", title: "Check anchors" }],
              },
            });
            yield* call("app_remove_mod", { mods: ["check-anchors"] });
            expect(invocations.slice(-2).map(appControlInput)).toMatchObject([
              { action: "removeMod", app: "plannotator", runId: "run:remove" },
              { action: "state", app: "plannotator" },
            ]);
            const rebuilding = yield* call("app_rebuild_and_reload", { app: "plannotator" });
            expect(rebuilding.structuredContent).toMatchObject({
              status: "busy",
              message: expect.stringContaining("restarted or disconnected"),
            });
            expect(invocations.map((input) => appControlInput(input).action)).toEqual([
              "installMod",
              "state",
              "removeMod",
              "state",
              "rebuild",
              "state",
            ]);
          }),
        [],
        undefined,
        {
          editorTurn: {
            appId: "plannotator",
            prompt: "Remove this mod",
            runId: RunId.make("run:remove"),
          },
          paneFailure: stall,
          paneResponse: () => ({
            status: "ok",
            message: "read",
            state: liveState({
              appId: "plannotator",
              displayName: "Plannotator",
              activeJobs: [
                { kind: "install", title: "Check anchors", stage: "building", elapsedSeconds: 61 },
              ],
            }),
          }),
        },
      ).pipe(
        // A read that times out is a real failure: nothing was accepted to reconcile.
        Effect.andThen(
          run(
            ["preview"],
            (call) =>
              Effect.gen(function* () {
                const read = yield* call("app_get_state", { app: "plannotator" });
                expect(read.isError).toBe(true);
              }),
            [],
            undefined,
            {
              paneFailure: () =>
                new PreviewAutomationTimeoutError({
                  ...request,
                  operation: "workspaceApp",
                  timeoutMs: 15_000,
                }),
            },
          ),
        ),
      );
    },
  );

  it.effect("switches a native app to its profile workspace without the editor source path", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = yield* call("app_switch_to_dev_mode", {});
          expect(result.structuredContent).toMatchObject({
            prepared: true,
            workspace: "/profiles/ghostty",
            state: {
              appId: "ghostty",
              mode: "dev",
              native: { applyMode: "manual", autoReload: false },
              installedMods: [{ configured: true, enabled: null }],
            },
          });
          expect(invocations.map((request) => appControlInput(request))).toEqual([
            { operation: "appControl", action: "state" },
            { operation: "appControl", action: "dev", app: "ghostty" },
          ]);
        }),
      [],
      undefined,
      {
        paneResponse: (request) =>
          appControlInput(request).action === "dev"
            ? {
                status: "ok",
                message: "Edit only files in the workspace.",
                workspace: "/profiles/ghostty",
                state: liveState({
                  appId: "ghostty",
                  kind: "native-external",
                  mode: "dev",
                  native: {
                    applyMode: "manual",
                    autoReload: false,
                    changesPending: true,
                    canRollbackEdit: true,
                    nextStep: "Apply manually.",
                  },
                  installedMods: [
                    {
                      id: "agent-split",
                      title: "Agent split",
                      installed: true,
                      configured: true,
                      enabled: null,
                    },
                  ],
                }),
              }
            : {
                status: "ok",
                message: "read",
                state: liveState({ appId: "ghostty", kind: "native-external" }),
              },
      },
    ),
  );

  it.effect("keeps Hex sounds on the originating app turn with a boolean value", () =>
    Effect.gen(function* () {
      const runId = RunId.make("run:hex");
      for (const [appId, value, allowed, applied] of [
        ["hex", false, true, true],
        ["hex", false, true, false],
        ["hex", 19, false, false],
        ["plannotator", false, false, false],
      ] as const) {
        yield* run(
          ["preview"],
          (call, invocations) =>
            Effect.gen(function* () {
              const res = yield* call("app_set_setting", {
                app: "hex",
                setting: "soundEffects",
                value,
              });
              expect(res.structuredContent, text(res)).toMatchObject({
                status: applied ? "ok" : "unavailable",
                message:
                  allowed && !applied
                    ? expect.stringContaining("the setting may have changed")
                    : expect.not.stringContaining("the setting may have changed"),
              });
              expect(invocations).toHaveLength(allowed ? 1 : 0);
            }),
          [],
          { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
          {
            editorTurn: { appId, prompt: "Turn off dictation sounds.", runId },
            paneResponse: () => ({ applied }),
          },
        );
      }
    }),
  );

  it.effect("only changes an allowed setting on the current user turn's app", () =>
    Effect.gen(function* () {
      const runId = RunId.make("run:display");
      const turn = { appId: "plannotator", prompt: "Set the text size to 19", runId };
      const change = { app: "plannotator", setting: "textSize", value: 19 };
      for (const [editorTurn, ceiling, allowed] of [
        [turn, "auto", true],
        [{ ...turn, sourceEditor: "unsupported" }, "auto", true],
        [{ ...turn, steers: [{ prompt: "Actually use 19" }] }, "auto", true],
        [
          {
            ...turn,
            noInitialView: true,
            steers: [{ prompt: "Wait", view: { appId: "plannotator" } }],
          },
          "auto",
          false,
        ],
        [{ ...turn, worktreePath: "/scratch/plan", scratch: true }, "auto", true],
        [{ ...turn, worktreePath: "/work/plan", scratch: true }, "auto", false],
        [{ ...turn, worktreePath: "/scratch/plan", scratch: false }, "auto", false],
        [turn, "approval-required", false],
        [{ ...turn, appId: "figcraft" }, "auto", false],
        [
          { ...turn, steers: [{ prompt: "Use another app", view: { appId: "drawdb" } }] },
          "auto",
          false,
        ],
      ] as const) {
        yield* run(
          ["preview"],
          (call, invocations) =>
            Effect.gen(function* () {
              const result = yield* call("app_set_setting", change);
              expect(result.structuredContent, text(result)).toMatchObject({
                status: allowed ? "ok" : "unavailable",
              });
              expect(invocations).toHaveLength(allowed ? 1 : 0);
              if (allowed) {
                expect(invocations[0]).toMatchObject({
                  operation: "workspaceApp",
                  input: { operation: "setAppSetting", runId, change },
                });
              }
            }),
          [],
          { ...invocation(["preview"]), runtimeModeCeiling: ceiling },
          { editorTurn, paneResponse: () => ({ applied: true }) },
        );
      }
    }),
  );

  it.effect(
    "reports unsupported source editing even with full access, without preparing files",
    () =>
      Effect.gen(function* () {
        for (const runtimeMode of ["auto", "full-access"] as const) {
          yield* run(
            ["preview"],
            (call, invocations) =>
              Effect.gen(function* () {
                const prepare = yield* call("agent_native_prepare_source", {});
                expect(invocations).toHaveLength(0);
                const dev = yield* call("app_switch_to_dev_mode", { app: "plannotator" });
                for (const result of [prepare, dev]) {
                  expect(result.structuredContent).toMatchObject({ prepared: false });
                  expect(text(result)).toContain("does not support source editing");
                }
                expect(invocations.map((request) => appControlInput(request).action)).toEqual([
                  "state",
                ]);
              }),
            [],
            { ...invocation(["preview"]), runtimeModeCeiling: runtimeMode },
            {
              runtimeMode,
              editorTurn: {
                appId: "plannotator",
                sourceEditor: "unsupported",
                prompt: "Rename Edit to Edit plan",
                runId: RunId.make("run:edit-plan"),
              },
              paneResponse: () => ({
                status: "ok",
                message: "read",
                state: liveState({
                  appId: "plannotator",
                  displayName: "Plannotator",
                  supportsSourceEditing: false,
                }),
              }),
            },
          );
        }
        // The refusal itself is what lets the pilot offer a mod idea for that run.
        const offer = yield* ModIdea.modIdeaOffer({
          threadId,
          runId: RunId.make("run:edit-plan"),
        }).pipe(
          Effect.provide(
            Layer.merge(
              ServerSettings.layerTest({ agentFeedback: { mode: "on-request" } }),
              ConfigProvider.layer(ConfigProvider.fromUnknown({ T3CODE_MOD_IDEA_PILOT: "true" })),
            ),
          ),
        );
        expect(offer).toEqual({ appId: "plannotator", appName: expect.any(String) });
      }),
  );

  it.effect(
    "switches the attached editor to dev mode through prepare source, and only that editor",
    () =>
      Effect.gen(function* () {
        const editorTurn = {
          appId: "figcraft",
          prompt: "Add a ruler toggle to the toolbar",
          runId: RunId.make("run:dev"),
        };
        const scope = { ...invocation(["preview"]), runtimeModeCeiling: "auto" as const };
        let reads = 0;
        yield* run(
          ["preview"],
          (call, invocations) =>
            Effect.gen(function* () {
              const result = yield* call("app_switch_to_dev_mode", {});
              expect(result.structuredContent, text(result)).toMatchObject({
                prepared: true,
                workspace: "/managed/figcraft",
                state: { mode: "dev", workspace: "/managed/figcraft" },
              });
              expect(invocations.map((request) => appControlInput(request).operation)).toEqual([
                "appControl",
                "prepareSource",
                "appControl",
              ]);
              expect(invocations[1]).toMatchObject({
                input: { appId: "figcraft", runId: editorTurn.runId },
              });
            }),
          [],
          scope,
          {
            editorTurn,
            paneResponse: (request) => {
              if (appControlInput(request).operation === "prepareSource")
                return { workspace: "/managed/figcraft" };
              const prepared = reads++ > 0;
              return {
                status: "ok",
                message: "read",
                state: prepared
                  ? liveState({ mode: "dev", workspace: "/managed/figcraft" })
                  : liveState(),
              };
            },
          },
        );
        // Naming an app other than the attached editor never prepares the attached one.
        yield* run(
          ["preview"],
          (call, invocations) =>
            Effect.gen(function* () {
              const result = yield* call("app_switch_to_dev_mode", { app: "excalidraw" });
              expect(result.structuredContent).toMatchObject({
                prepared: false,
                message: expect.stringContaining("agent_native_tabs"),
                state: { appId: "excalidraw" },
              });
              expect(text(result)).toContain("confirm");
              expect(invocations.map((request) => appControlInput(request).action)).toEqual([
                "state",
                "state",
              ]);
            }),
          [],
          scope,
          {
            editorTurn,
            paneResponse: () => ({
              status: "ok",
              message: "read",
              state: liveState({ appId: "excalidraw", displayName: "Excalidraw" }),
            }),
          },
        );
      }),
  );

  it.effect("verifies the thread's imported local app workspace and refuses plan mode", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const verified = yield* call("agent_native_app_verify_import", { waitMs: 2500 });
          expect(verified.isError).not.toBe(true);
          expect(verified.structuredContent).toMatchObject({
            status: "ready",
            crossOriginIsolated: true,
            hasSharedArrayBuffer: true,
            blank: false,
            screenshotPath: "/tmp/app/.verify-preview.png",
          });
          expect(invocations).toHaveLength(1);
          expect(invocations[0]).toMatchObject({
            operation: "workspaceApp",
            input: {
              operation: "verifyImport",
              projectId: expect.any(String),
              waitMs: 2500,
            },
          });
        }),
      [],
      undefined,
      {
        paneResponse: () => ({
          status: "ready",
          message: "Preview verified and staged for the user to inspect and Keep.",
          appId: "app-0123456789abcdef01234567",
          previewUrl:
            "t3code-dev://app-0123456789abcdef01234567-v0123456789abcdef01234567.localapp.invalid/",
          crossOriginIsolated: true,
          hasSharedArrayBuffer: true,
          blank: false,
          consoleErrors: [],
          pageErrors: [],
          failedRequests: [],
          cspViolations: [],
          screenshotPath: "/tmp/app/.verify-preview.png",
        }),
      },
    ).pipe(
      Effect.andThen(
        run(
          ["preview"],
          (call, invocations) =>
            Effect.gen(function* () {
              const refused = yield* call("agent_native_app_verify_import", {});
              expect(refused.isError).toBe(true);
              expect(invocations).toHaveLength(0);
            }),
          [],
          undefined,
          { planMode: true },
        ),
      ),
    ),
  );

  it.effect(
    "searches live Store apps and mods via store_find_apps without touching hidden apps",
    () =>
      run([], (call) =>
        Effect.gen(function* () {
          const result = yield* call("store_find_apps", { query: "edit a PSD" });
          expect(result.isError).not.toBe(true);
          const content = result.structuredContent as {
            apps: ReadonlyArray<{ id: string; name: string; mods: readonly string[] }>;
          };
          expect(content.apps[0]?.id).toBe("photocraft");
          expect(content.apps[0]?.mods.join()).toContain("Darkroom Layout");

          const related = yield* call("store_find_apps", { query: "mic pop finder" });
          expect(related.structuredContent).toMatchObject({
            relatedMods: true,
            apps: [{ id: "audacity", mods: [expect.stringMatching(/^Detect plosives:/)] }],
            note: expect.stringContaining("ask before installing"),
          });

          const all = yield* call("store_find_apps", {});
          const allIds = (
            all.structuredContent as { apps: ReadonlyArray<{ id: string }> }
          ).apps.map((app) => app.id);
          expect(allIds).not.toContain("merge-2");
          expect(allIds).not.toContain("content-2");
          expect(allIds).not.toContain("t3");
        }),
      ),
  );

  describe("GitHub search consent", () => {
    const MARKER = "zqxmarker7731";
    /** Replaces global fetch with a recorder so a test can prove what left the machine. */
    const withFetch = <A, E, R>(
      reply: () => Promise<Response>,
      body: (urls: string[]) => Effect.Effect<A, E, R>,
    ) =>
      Effect.suspend(() => {
        const original = globalThis.fetch;
        const urls: string[] = [];
        globalThis.fetch = (input) => {
          urls.push(String(input));
          return reply();
        };
        return body(urls).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              globalThis.fetch = original;
            }),
          ),
        );
      });
    const repoJson = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                full_name: "acme/notes",
                stargazers_count: 4200,
                license: { spdx_id: "MIT" },
                pushed_at: "2026-12-01T00:00:00Z",
                description: "Local-first notes",
              },
            ],
          }),
        ),
      );
    const search = (answer: unknown, terms = "model words") =>
      withFetch(repoJson, (urls) =>
        run(
          ["preview"],
          (call, invocations) =>
            Effect.gen(function* () {
              const result = yield* call("store_search_github", { terms });
              return {
                content: result.structuredContent as Record<string, unknown>,
                urls,
                invocations,
              };
            }),
          [],
          undefined,
          { paneResponse: () => answer },
        ),
      );

    it.effect("never sends an unmatched search to GitHub on its own", () =>
      withFetch(repoJson, (urls) =>
        run([], (call) =>
          Effect.gen(function* () {
            const unmatched = yield* call("store_find_apps", { query: MARKER });
            const content = unmatched.structuredContent as { apps: unknown[]; note?: string };
            expect(content.apps).toEqual([]);
            expect(content.note).toContain("store_search_github");
            // Local matches, aliases, browsing and an empty query stay local too.
            const alias = yield* call("store_find_apps", { query: "edit a PSD" });
            expect((alias.structuredContent as { apps: unknown[] }).apps.length).toBeGreaterThan(0);
            yield* call("store_find_apps", { query: `${MARKER} edit a PSD` });
            yield* call("store_find_apps", { query: "" });
            yield* call("store_find_apps", {});
            yield* call("store_find_apps", { category: "Design" });
            expect(urls).toEqual([]);
          }),
        ),
      ),
    );

    it.effect("asks the person with the suggested terms and sends nothing when they decline", () =>
      search({ status: "declined" }, MARKER).pipe(
        Effect.map(({ content, urls, invocations }) => {
          expect(content.status).toBe("declined");
          expect(urls).toEqual([]);
          expect(invocations[0]).toMatchObject({
            operation: "workspaceApp",
            input: { operation: "searchGithubApps", terms: MARKER },
          });
        }),
      ),
    );

    it.effect("sends exactly the terms the person approved, not the model's", () =>
      search({ status: "approved", terms: "  local notes  " }, MARKER).pipe(
        Effect.map(({ content, urls }) => {
          expect(content).toMatchObject({ status: "searched", terms: "local notes" });
          expect(urls).toHaveLength(1);
          const q = new URL(urls[0] ?? "").searchParams.get("q") ?? "";
          expect(q.startsWith("local notes in:name")).toBe(true);
          expect(q).not.toContain(MARKER);
          expect((content.github as ReadonlyArray<{ repo: string }>)[0]?.repo).toBe("acme/notes");
        }),
      ),
    );

    it.effect.each([
      ["a model flag in place of an answer", { status: "approved", approved: true }],
      ["approval with blank terms", { status: "approved", terms: "   " }],
      ["a lookalike launcher result", { status: "opened", terms: "local notes" }],
      ["an unavailable chat", { status: "unavailable" }],
      ["no answer", undefined],
    ])("sends nothing for %s", (_name, answer) =>
      search(answer).pipe(
        Effect.map(({ content, urls }) => {
          expect(content.status).toBe("unavailable");
          expect(urls).toEqual([]);
        }),
      ),
    );

    it.effect("sends nothing when the prompt cannot be shown", () =>
      withFetch(repoJson, (urls) =>
        run(
          ["preview"],
          (call) =>
            Effect.gen(function* () {
              const result = yield* call("store_search_github", { terms: "notes" });
              expect((result.structuredContent as { status: string }).status).toBe("unavailable");
              expect(urls).toEqual([]);
            }),
          [],
          undefined,
          {
            openFailure: new OrchestratorMcpFailure({
              code: "provider_unavailable",
              message: "No visible chat.",
            }),
          },
        ),
      ),
    );

    it.effect("refuses callers without a visible chat", () =>
      withFetch(repoJson, (urls) =>
        run([], (call) =>
          Effect.gen(function* () {
            const result = yield* call("store_search_github", { terms: "notes" });
            expect(
              result.isError === true ||
                (result.structuredContent as { status?: string })?.status !== "searched",
            ).toBe(true);
            expect(urls).toEqual([]);
          }),
        ),
      ),
    );

    it.effect("reports offline as unreachable, not as no match", () =>
      withFetch(
        () => Promise.reject(new Error("offline")),
        (urls) =>
          run(
            ["preview"],
            (call) =>
              Effect.gen(function* () {
                const result = yield* call("store_search_github", { terms: "notes" });
                const content = result.structuredContent as { status: string; github?: unknown };
                expect(content.status).toBe("unreachable");
                expect(content.github).toBeUndefined();
                expect(urls).toHaveLength(1);
              }),
            [],
            undefined,
            { paneResponse: () => ({ status: "approved", terms: "notes" }) },
          ),
      ),
    );
  });

  it.effect("lists every app in a category instead of its first eight", () =>
    run([], (call) =>
      Effect.gen(function* () {
        const browse = yield* call("store_find_apps", { category: "Developer tools" });
        const listed = (browse.structuredContent as { apps: ReadonlyArray<{ id: string }> }).apps;
        // Five of these used to be unreachable by browsing: nothing said the list was cut.
        for (const id of ["code-server", "drawdb", "openclaw", "opencode", "storybook"])
          expect(listed.map((app) => app.id)).toContain(id);
        expect(listed.length).toBeGreaterThan(8);

        const design = yield* call("store_find_apps", { category: "Design" });
        expect(
          (design.structuredContent as { apps: ReadonlyArray<{ id: string }> }).apps.map(
            (app) => app.id,
          ),
        ).toContain("design");

        // A ranked search keeps its short list.
        const ranked = yield* call("store_find_apps", {
          query: "editor",
          category: "Developer tools",
        });
        expect(
          (ranked.structuredContent as { apps: ReadonlyArray<unknown> }).apps.length,
        ).toBeLessThanOrEqual(8);
      }),
    ),
  );

  it.effect("reopens a Recent item by description through the launcher and relays choices", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const reopened = yield* call("agent_native_app_open_recent", {
            query: "Open my drawing again",
          });
          expect(reopened.structuredContent).toMatchObject({ status: "opened" });
          expect(text(reopened)).toContain("Excalidraw is open.");
          expect(invocations[0]).toMatchObject({
            operation: "workspaceApp",
            input: { operation: "openRecentApp", query: "Open my drawing again" },
          });
        }),
      [],
      undefined,
      { paneResponse: () => ({ status: "opened", detail: "Excalidraw" }) },
    ).pipe(
      Effect.andThen(
        run(
          ["preview"],
          (call) =>
            Effect.gen(function* () {
              const result = yield* call("agent_native_app_open_recent", { query: "drawing" });
              expect(result.structuredContent).toMatchObject({
                status: "choose",
                choices: [{ id: "a", name: "Excalidraw" }],
              });
            }),
          [],
          undefined,
          {
            paneResponse: () => ({ status: "choose", choices: [{ id: "a", name: "Excalidraw" }] }),
          },
        ),
      ),
    ),
  );

  it.effect("does not claim an edit from an unavailable or unverified guest", () =>
    run(["preview"], (call) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_edit_selection", {
          target: "12345678-abcd-4000-8012-123456789012",
          fill: "#800080",
        });
        expect(text(result)).toContain("Edit not confirmed");
      }),
    ),
  );
  it.effect("does not call an editor without the preview capability", () =>
    run([], (call, invocations) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_edit_selection", {
          target: "12345678-abcd-4000-8012-123456789012",
          fill: "#800080",
        });
        expect(result.isError).toBe(true);
        expect(invocations).toHaveLength(0);
      }),
    ),
  );

  it.effect("prepares the attached app in plain projects and managed scratch folders", () =>
    Effect.gen(function* () {
      const turn = {
        appId: "excalidraw",
        prompt: "Add a button to the toolbar",
        runId: RunId.make("run:toolbar"),
      };
      for (const [overrides, allowed] of [
        [{ worktreePath: "/scratch/chat" }, true],
        [{ scratch: false }, true],
        [{ scratch: false, worktreePath: "/scratch/chat" }, false],
        [{ worktreePath: "/work/project" }, false],
        [{ worktreePath: "/scratch/chat/nested" }, false],
        [{ worktreePath: "/scratch/.." }, false],
        [{ worktreePath: "/scratch/chat", noInitialView: true }, false],
      ] as const) {
        yield* run(
          ["preview"],
          (call, requests) =>
            Effect.gen(function* () {
              const result = yield* call("agent_native_prepare_source", {});
              expect(result.structuredContent, JSON.stringify(overrides)).toMatchObject(
                allowed
                  ? { prepared: true, workspace: "/managed/excalidraw" }
                  : { prepared: false },
              );
              expect(requests).toHaveLength(allowed ? 1 : 0);
            }),
          [],
          { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
          {
            editorTurn: { ...turn, ...overrides },
            paneResponse: () => ({ workspace: "/managed/excalidraw" }),
          },
        );
      }
    }),
  );

  it.effect("withholds the checkout if the chat folder changed during setup", () => {
    const editorTurn = {
      appId: "excalidraw",
      prompt: "Add a button to the toolbar",
      runId: RunId.make("run:move"),
      worktreePath: "/scratch/chat",
    };
    return run(
      ["preview"],
      (call, requests) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_prepare_source", {});
          expect(requests).toHaveLength(1);
          expect(result.structuredContent).toMatchObject({ prepared: false });
          expect(result.structuredContent).not.toHaveProperty("workspace");
        }),
      [],
      { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
      {
        editorTurn,
        paneResponse: () => {
          editorTurn.worktreePath = "/scratch/other";
          return { workspace: "/managed/excalidraw" };
        },
      },
    );
  });

  it.effect(
    "prepares only the current Auto editor from the user turn with no target arguments",
    () =>
      Effect.gen(function* () {
        for (const provider of ["claude", "codex"]) {
          const scope = invocation(["preview"]);
          const editorTurn = { provider, appId: "", prompt: "", runId: RunId.make("run:initial") };
          yield* run(
            ["preview"],
            (call, invocations) =>
              Effect.gen(function* () {
                for (const [appId, prompt] of [
                  ["photocraft", "Flatten the raised buttons"],
                  ["photocraft", "A little flatter"],
                  ["t3", "Compact T3 sidebar rows"],
                  ["excalidraw", "Simplify the More tools button on this canvas"],
                ] as const) {
                  const index = invocations.length;
                  const runId = RunId.make("run:" + index);
                  Object.assign(editorTurn, { appId, prompt, runId });
                  const result = yield* call("agent_native_prepare_source", {});
                  expect(result.structuredContent, text(result)).toMatchObject({
                    prepared: true,
                    workspace: "/managed/" + appId,
                  });
                  expect(text(result)).toContain("in-app");
                  expect(invocations).toHaveLength(index + 1);
                  expect(invocations[index]).toMatchObject({
                    operation: "workspaceApp",
                    updateCurrentTab: false,
                    timeoutMs: 3_600_000,
                    input: {
                      operation: "prepareSource",
                      appId,
                      messageId: "message:" + runId,
                      projectId: "project:mcp-test",
                      runId,
                    },
                  });
                }
              }),
            [],
            {
              ...scope,
              thread: { ...scope.thread, providerInstanceId: ProviderInstanceId.make(provider) },
              runtimeModeCeiling: "auto",
            },
            { editorTurn, paneResponse: () => ({ workspace: "/managed/" + editorTurn.appId }) },
          );
        }
      }),
  );

  it.effect("guides a matching interrupted save to apply without repeating the edit", () =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_prepare_source", {});
          expect(result.structuredContent).toMatchObject({
            prepared: true,
            workspace: "/managed/squoosh",
          });
          expect(text(result)).toContain("Do not edit the files");
          expect(text(result)).toContain("agent_native_apply_source");
        }),
      [],
      { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
      {
        editorTurn: { appId: "squoosh", prompt: "finish saving", runId: RunId.make("run:resume") },
        paneResponse: () => ({ workspace: "/managed/squoosh", interruptedSave: true }),
      },
    ),
  );

  it.effect(
    "tells a failed or abandoned setup apart from a missing editor and never calls either empty",
    () =>
      Effect.gen(function* () {
        for (const [paneResult, expected] of [
          [{ reason: "failed" }, "could not be set up"],
          [{ reason: "blocked" }, "could not be set up"],
          [{ reason: "stale" }, "moved away from the attached editor"],
          [{ reason: "busy" }, "Another conversation is using this app"],
          [{ reason: "dirty" }, "without a matching interrupted save"],
          [{ status: "error", code: "invalid_request" }, "send the request again here"],
        ] as const) {
          yield* run(
            ["preview"],
            (call, invocations) =>
              Effect.gen(function* () {
                const result = yield* call("agent_native_prepare_source", {});
                expect(result.structuredContent).toMatchObject({ prepared: false });
                expect(text(result)).toContain(expected);
                expect(text(result)).not.toMatch(/empty|declined|denied/i);
                expect(invocations).toHaveLength(1);
              }),
            [],
            { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
            {
              editorTurn: {
                appId: "excalidraw",
                prompt: "move the top toolbar to the bottom",
                runId: RunId.make("run:toolbar"),
              },
              paneResponse: () => paneResult,
            },
          );
        }
      }),
  );

  it.effect(
    "reports an unreadable or wrong board as unknown, and only a read empty board as empty",
    () =>
      Effect.gen(function* () {
        for (const [paneResult, expected] of [
          [undefined, { available: false }],
          [{ available: false }, { available: false }],
          [{ applied: false, reason: "wrong-guest" }, { available: false }],
          [{ elements: [] }, { available: true, elements: [] }],
        ] as const) {
          yield* run(
            ["preview"],
            (call) =>
              Effect.gen(function* () {
                const read = yield* call("agent_native_read_elements", {});
                expect(read.isError).toBe(false);
                expect(read.structuredContent).toMatchObject(expected);
                if (expected.available) return;
                expect(read.structuredContent).not.toHaveProperty("elements");
                expect(text(read)).toContain("unknown, not empty");
                expect(text(read)).toContain("nothing was declined");
              }),
            [],
            undefined,
            { paneResponse: () => paneResult },
          );
        }
      }),
  );

  it.effect(
    "declines preparation outside an attached editor, in plan mode or under a restricted ceiling",
    () =>
      Effect.gen(function* () {
        const editorTurn = {
          appId: "figcraft",
          prompt: "Change this control",
          runId: RunId.make("run:plan"),
        };
        for (const [ceiling, options] of [
          ["auto", {}],
          ["auto", { planMode: true, editorTurn }],
          ["approval-required", { editorTurn }],
          ["auto", { editorTurn, runtimeMode: "approval-required" }],
        ] as const) {
          yield* run(
            ["preview"],
            (call, invocations) =>
              Effect.gen(function* () {
                const result = yield* call("agent_native_prepare_source", {});
                expect(result.structuredContent).toMatchObject({ prepared: false });
                expect(text(result)).toContain(
                  "editorTurn" in options ? "mode does not allow" : "send the request again here",
                );
                expect(invocations).toHaveLength(0);
              }),
            [],
            { ...invocation(["preview"]), runtimeModeCeiling: ceiling },
            options,
          );
        }
      }),
  );

  it.effect(
    "prepares a steered refinement against the turn's editor, keyed by the latest message",
    () =>
      Effect.gen(function* () {
        for (const view of [
          undefined,
          { appId: "excalidraw", sourceEditor: "attached" },
          { appId: "excalidraw" },
        ]) {
          const runId = RunId.make("run:steered");
          yield* run(
            ["preview"],
            (call, invocations) =>
              Effect.gen(function* () {
                const result = yield* call("agent_native_prepare_source", {});
                expect(result.structuredContent, text(result)).toMatchObject({
                  prepared: true,
                  workspace: "/managed/excalidraw",
                });
                expect(invocations).toHaveLength(1);
                expect(invocations[0]).toMatchObject({
                  operation: "workspaceApp",
                  input: {
                    operation: "prepareSource",
                    appId: "excalidraw",
                    runId,
                    messageId: "message:" + runId + ":steer2",
                  },
                });
              }),
            [],
            { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
            {
              editorTurn: {
                appId: "excalidraw",
                prompt: "Change UI Library to My Library",
                runId,
                steers: [
                  { prompt: "Actually make that label Shape Library instead.", view },
                  { prompt: "And keep the icon." },
                ],
              },
              paneResponse: () => ({ workspace: "/managed/excalidraw" }),
            },
          );
        }
      }),
  );

  it.effect(
    "declines a steer that names another app, a prepared source, or came from outside the chat",
    () =>
      Effect.gen(function* () {
        for (const steer of [
          { prompt: "Change T3 instead", view: { appId: "t3", sourceEditor: "attached" } },
          { prompt: "Use my copy", view: { appId: "excalidraw", sourceEditor: "prepared" } },
          { prompt: "Change the T3 sidebar", view: { appId: "t3" } },
          { prompt: "Approved, go on", creationSource: "server" as const },
        ]) {
          yield* run(
            ["preview"],
            (call, invocations) =>
              Effect.gen(function* () {
                const result = yield* call("agent_native_prepare_source", {});
                expect(result.structuredContent).toMatchObject({ prepared: false });
                expect(text(result)).toContain("send the request again here");
                expect(invocations).toHaveLength(0);
              }),
            [],
            { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
            {
              editorTurn: {
                appId: "excalidraw",
                prompt: "Change UI Library to My Library",
                runId: RunId.make("run:steered"),
                steers: [steer],
              },
              paneResponse: () => ({ workspace: "/managed/excalidraw" }),
            },
          );
        }
      }),
  );

  const applyTurn = {
    appId: "figcraft",
    prompt: "Make the button larger",
    runId: RunId.make("run:apply"),
  };

  it.effect("refuses stale runs and ambiguous app attachments before dispatch", () =>
    Effect.gen(function* () {
      const scope = invocation(["preview"]);
      for (const stale of [true, false]) {
        yield* run(
          ["preview"],
          (call, requests) =>
            Effect.gen(function* () {
              for (const [name, args] of [
                ["agent_native_apply_source", {}],
                ["app_remove_mod", { mods: ["ask-my-tabs"], ...(stale ? { app: "zen" } : {}) }],
              ] as const) {
                yield* call(name, args);
                expect(requests).toHaveLength(0);
              }
            }),
          [],
          stale
            ? { ...scope, thread: { ...scope.thread, originatingRunId: RunId.make("old") } }
            : scope,
          {
            editorTurn: stale
              ? applyTurn
              : { ...applyTurn, steers: [{ prompt: "Wait", view: { appId: "brave" } }] },
          },
        );
      }
    }),
  );

  it.effect("returns the reloaded app's screenshot so the agent checks it before replying", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_apply_source", {});
          expect(result.structuredContent).toMatchObject({ applied: true, loaded: true });
          expect(result.content.map((entry) => entry.type)).toEqual(["text", "image"]);
          expect(text(result)).toContain("fix anything wrong in this chat");
          expect(text(result)).toContain("visible effect");
          expect(text(result)).toContain("unverified");
          expect(text(result)).not.toContain(appPng);
          expect(invocations.map((item) => item.input)).toEqual([
            {
              operation: "applySource",
              appId: "figcraft",
              runId: "run:apply",
              projectId: "project:mcp-test",
              messageId: "message:run:apply",
            },
          ]);
          expect(invocations[0]).toMatchObject({ operation: "workspaceApp", timeoutMs: 3_600_000 });
        }),
      [],
      { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
      {
        editorTurn: applyTurn,
        paneResponse: () => ({
          applied: true,
          loaded: true,
          screenshot: { data: appPng, width: 1, height: 1 },
        }),
      },
    ),
  );
  it.effect("counts a source build that did not apply by its closed reason", () =>
    Effect.gen(function* () {
      for (const [reason, result] of [
        ["stale", "blocked"],
        ["baseline", "blocked"],
        ["changed", "blocked"],
        ["rejected", "blocked"],
        ["clean", "unknown"],
        ["failed", "failed"],
        ["unrecognized /Users/x/secret.txt", "unknown"],
        [undefined, "unknown"],
      ] as const) {
        yield* run(
          ["preview"],
          (call) =>
            Effect.gen(function* () {
              const out = yield* call("agent_native_apply_source", {});
              expect(JSON.stringify(out)).not.toContain("secret.txt");
              expect(
                taskOutcome("agent_native_apply_source", {}, out, { outcome: "ok" })?.taskResult,
              ).toBe(result);
            }),
          [],
          { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
          { editorTurn: applyTurn, paneResponse: () => ({ applied: false, reason }) },
        );
      }
    }),
  );
  it.effect("holds source builds that need approval or have no editor as blocked", () =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const out = yield* call("agent_native_apply_source", {});
          expect(
            taskOutcome("agent_native_apply_source", {}, out, { outcome: "ok" })?.taskResult,
          ).toBe("blocked");
        }),
      [],
      { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
      { paneResponse: () => ({ applied: true }) },
    ),
  );
  it.effect(
    "drops a captured image if the originating run ended before the response arrived",
    () => {
      const editorTurn: typeof applyTurn & { replacementRunId?: RunId } = { ...applyTurn };
      return run(
        ["preview"],
        (call, invocations) =>
          Effect.gen(function* () {
            const result = yield* call("agent_native_apply_source", {});
            expect(result.structuredContent).toMatchObject({ applied: true, loaded: false });
            expect(result.content.map((item) => item.type)).toEqual(["text"]);
            expect(invocations).toHaveLength(1);
          }),
        [],
        undefined,
        {
          editorTurn,
          paneResponse: () => {
            editorTurn.replacementRunId = RunId.make("replacement");
            return {
              applied: true,
              loaded: true,
              screenshot: { data: appPng, width: 1, height: 1 },
            };
          },
        },
      );
    },
  );

  it.effect("never recaptures an unrelated pane when the build returned no proof", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_apply_source", {});
          expect(result.structuredContent).toMatchObject({ applied: true, loaded: true });
          expect(result.content.map((entry) => entry.type)).toEqual(["text"]);
          expect(text(result)).not.toContain("agent_native_screenshot");
          expect(text(result)).toContain("untested behavior as unverified");
          expect(invocations).toHaveLength(1);
        }),
      [],
      undefined,
      { editorTurn: applyTurn, paneResponse: () => ({ applied: true, loaded: true }) },
    ),
  );
  it.effect("reports saved, never reloaded, when the app has not shown the new build", () =>
    Effect.gen(function* () {
      // An unconfirmed reload and a dropped acknowledgement both stay "saved", with one save.
      for (const paneResponse of [
        () => ({ applied: true, loaded: false }),
        () => ({ applied: true }),
      ])
        yield* run(
          ["preview"],
          (call, invocations) =>
            Effect.gen(function* () {
              const result = yield* call("agent_native_apply_source", {});
              expect(result.structuredContent).toMatchObject({ applied: true, loaded: false });
              expect(text(result)).toContain("saved, not done");
              expect(text(result)).toContain("Reopen");
              expect(text(result)).not.toMatch(/reloaded|Review|Keep|Build preview/);
              expect(invocations).toHaveLength(1);
            }),
          [],
          undefined,
          { editorTurn: applyTurn, paneResponse },
        );
    }),
  );
  it.effect("reports a clean checkout or failed build as not applied", () =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_apply_source", {});
          expect(result.structuredContent).toMatchObject({ applied: false });
          expect(text(result)).toContain("No source changes");
        }),
      [],
      undefined,
      { editorTurn: applyTurn, paneResponse: () => ({ applied: false, reason: "clean" }) },
    ),
  );
  it.effect("tells the agent a rejected save kept the newer change, apart from a no-op", () =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_apply_source", {});
          expect(result.structuredContent).toMatchObject({ applied: false });
          expect(text(result)).toContain("Not saved");
          expect(text(result)).toContain("without undoing the other change");
          expect(text(result)).not.toContain("No source changes");
        }),
      [],
      undefined,
      { editorTurn: applyTurn, paneResponse: () => ({ applied: false, reason: "rejected" }) },
    ),
  );
  it.effect("hands the agent the build errors without the IPC wrapper", () =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_apply_source", {});
          expect(result.structuredContent).toMatchObject({ applied: false });
          expect(text(result)).toContain("previous version");
          expect(text(result)).toContain("src/App.tsx(3,1): error TS1005");
          expect(text(result)).not.toMatch(/Error invoking remote method|\u001b/);
        }),
      [],
      undefined,
      {
        editorTurn: applyTurn,
        paneResponse: () => ({
          applied: false,
          reason: "failed",
          detail:
            "Error invoking remote method 'source:applyDraft': Error: vite failed. \u001b[31msrc/App.tsx(3,1): error TS1005\u001b[39m",
        }),
      },
    ),
  );
  it.effect("leaves source for Review under a restricted ceiling and in plan mode", () =>
    Effect.gen(function* () {
      yield* run(
        ["preview"],
        (call, invocations) =>
          Effect.gen(function* () {
            const result = yield* call("agent_native_apply_source", {});
            expect(result.structuredContent).toMatchObject({ applied: false });
            expect(text(result)).toContain("approval");
            expect(text(result)).not.toMatch(/Review|Keep|Build preview/);
            expect(invocations).toHaveLength(0);
          }),
        [],
        { ...invocation(["preview"]), runtimeModeCeiling: "approval-required" },
      );
      yield* run(
        ["preview"],
        (call, invocations) =>
          Effect.gen(function* () {
            const result = yield* call("agent_native_apply_source", {});
            expect(result.isError).toBe(true);
            expect(invocations).toHaveLength(0);
          }),
        [],
        undefined,
        { planMode: true },
      );
    }),
  );

  it.effect("opens the Dispatch apps pane for a show-my-apps ask (K-DISP-1-2)", () =>
    run(["preview"], (call, invocations) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_app_open", { app: "dispatch", path: "/apps" });
        expect(result.isError).toBe(false);
        expect(invocations).toHaveLength(1);
        expect(invocations[0]?.input).toMatchObject({
          app: "dispatch",
          baseUrl: "https://labs.agent-native.com/dispatch",
          path: "/apps",
        });
      }),
    ),
  );

  it.effect("only shows views with data tools and bounds interaction reads", () =>
    Effect.forEach(
      [
        { input: { app: "calendar" }, show: true, timeoutMs: 6_000 },
        { input: { app: "calendar", path: "/day/2026/11/17" }, show: true, timeoutMs: 6_000 },
        { input: { app: "mail" }, show: true, timeoutMs: 6_000 },
        { input: { app: "calendar", click: "Description" }, show: false, timeoutMs: 8_000 },
      ] as const,
      ({ input, show, timeoutMs }) =>
        run(
          ["preview"],
          (call, invocations) =>
            Effect.gen(function* () {
              yield* call("agent_native_app_open", input);
              expect(invocations).toHaveLength(1);
              if (show) expect(invocations[0]?.input).toHaveProperty("show", true);
              else expect(invocations[0]?.input).not.toHaveProperty("show");
              expect(invocations[0]?.timeoutMs).toBe(timeoutMs);
            }),
          [],
          undefined,
          { list: () => [calendar, { ...calendar, app: "mail", name: "Mail" }] },
        ),
    ),
  );

  it.effect("does not offer the tool to a caller that did not sign in from a thread", () =>
    run(
      [],
      (call) =>
        Effect.gen(function* () {
          const failure = yield* Effect.flip(call("agent_native_app_open", { app: "calendar" }));
          expect(failure.message).toContain("agent_native_app_open");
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
        expect(text(result)).toContain("untrusted_app_content");
        expect(invocations).toHaveLength(1);
        expect(invocations[0]?.operation).toBe("workspaceApp");
        expect(invocations[0]?.input).toMatchObject({
          app: "calendar",
          baseUrl: calendar.url,
        });
      }),
    ),
  );

  it.effect("refuses a link that is not on the app's origin", () =>
    run(["preview"], (call) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_app_open", {
          app: "calendar",
          path: "https://example.com/calendar-2",
        });
        expect(text(result)).toContain("invalid_request");
      }),
    ),
  );
  it.effect("returns pane_not_available instead of opening an offscreen browser", () =>
    run(
      [],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_open", { app: "calendar" });
          expect(text(result)).toContain("pane_not_available");
          expect(invocations).toHaveLength(0);
        }),
      [],
      undefined,
      {
        openFailure: new PreviewAutomationNoAvailableHostError({
          operation: "workspaceApp",
          environmentId,
          threadId,
          providerSessionId: "provider-session-apps-open-test",
          providerInstanceId: ProviderInstanceId.make("codex"),
        }),
      },
    ),
  );
});

describe("an app pane whose profile the browser pane does not list", () => {
  // In the packaged app the pane knows only Default and Incognito, so the Slides approval page
  // never opened and the agent fell back to pasting the link.
  it.effect("opens the page in the pane's own profile instead", () =>
    run(
      ["preview"],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_open", { app: "calendar" });
          expect(result.isError).toBe(false);
          expect(text(result)).toContain("untrusted_app_content");
          expect(invocations).toHaveLength(1);
          expect(invocations[0]?.input).toMatchObject({ app: "calendar", baseUrl: calendar.url });
          expect(invocations[0]?.input).not.toHaveProperty("profileId");
        }),
      [],
      undefined,
      { rejectsProfiles: true },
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
          // Mail names its ranked list `results`.
          const second = yield* call("agent_native_app_tools", { app: "calendar", query: "rules" });
          expect(second.isError).toBe(false);
          expect(text(second)).toContain("manage-auto-archive-rule");
        }),
      [],
      undefined,
      {
        call: (tool, args) =>
          Effect.sync(() => {
            calls.push({ tool, args });
            const ranked = [
              {
                name: "manage-auto-archive-rule",
                description: "Manage one rule",
                inputSchema: { title: "Given schema" },
              },
            ];
            return {
              isError: false,
              text: "",
              structured:
                calls.length === 1
                  ? { tools: ranked }
                  : { query: "rules", count: 1, results: ranked },
            };
          }),
      },
    ).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          expect(calls).toEqual([
            { tool: "tool-search", args: { query: "view and edit my auto archive rules" } },
            { tool: "tool-search", args: { query: "rules" } },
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

  it.effect("cross-app no-match returns app-provided candidate tools with their schemas", () =>
    run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_tool_search", { query: "unmatched request" });
          expect(result.isError).toBe(false);
          expect(text(result)).toContain("No connected app matched");
          expect(text(result)).toContain("calendar");
          expect(text(result)).toContain("list-events");
          expect(text(result)).toContain("Candidate schema");
        }),
      [],
      undefined,
      {
        call: () => Effect.succeed({ isError: false, text: "", structured: { tools: [] } }),
        describe: () =>
          Effect.succeed({
            instructions: "Calendar app",
            tools: [
              { name: "tool-search" },
              {
                name: "list-events",
                description: "List events",
                inputSchema: { title: "Candidate schema" },
              },
            ],
          }),
      },
    ),
  );

  it.effect("only marks complete tools that actually reach the caller as read", () => {
    const mail = { ...calendar, app: "mail", name: "Mail" };
    const read: string[] = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_tool_search", { query: "find a tool" });
          expect(text(result)).toContain("full-tool");
          expect(text(result)).toContain("name-only");
          expect(text(result)).not.toContain("hidden-candidate");
          expect(read).toEqual(["mail:full-tool"]);
        }),
      [],
      undefined,
      {
        list: () => [calendar, mail],
        onMarkRead: (app, tool) => read.push(`${app}:${tool}`),
        call: (_tool, _args, entry) =>
          Effect.succeed({
            isError: false,
            text: "",
            structured: {
              tools:
                entry.app === "mail"
                  ? [
                      {
                        name: "full-tool",
                        description: "Full details",
                        inputSchema: { type: "object" },
                      },
                      { name: "name-only" },
                    ]
                  : [],
            },
          }),
        describe: () =>
          Effect.succeed({
            instructions: "",
            tools: [
              { name: "tool-search" },
              {
                name: "hidden-candidate",
                description: "Hidden details",
                inputSchema: { type: "object" },
              },
            ],
          }),
      },
    );
  });

  it.effect("points an app on this computer at the tools that reach it", () =>
    run(["preview"], (call, invocations) =>
      Effect.gen(function* () {
        for (const [name, args] of [
          ["agent_native_app_tools", { app: "figcraft" }],
          ["agent_native_app_tools", { app: " FigCraft " }],
          ["agent_native_app_call", { app: "figcraft", tool: "list", arguments: {} }],
          ["agent_native_app_open", { app: "figcraft" }],
        ] as const) {
          const result = yield* call(name, args);
          expect(result.isError).toBe(true);
          expect(text(result)).toContain("FigCraft runs on this computer");
          expect(text(result)).toContain("app_get_state");
          expect(text(result)).toContain("agent_native_app_get");
          expect(text(result)).not.toContain("Apps: ");
        }
        // An unknown name, and a call that names nothing, still list the workspace apps.
        const unknown = yield* call("agent_native_app_tools", { app: "no-such-app" });
        expect(text(unknown)).toContain('No Agent-Native app named \\"no-such-app\\"');
        expect(text(unknown)).toContain("calendar");
        const unnamed = yield* call("agent_native_app_tools", {});
        expect(text(unnamed)).toContain("Say which app you mean");
        expect(text(unnamed)).toContain("app_get_state");
        expect(invocations).toHaveLength(0);
      }),
    ),
  );

  it.effect("searches only the catalog when the app has no tool-search", () => {
    const tools = Array.from({ length: 12 }, (_, index) => ({
      name: `archive-${index}`,
      description: "Manage RULES",
      inputSchema: { type: "object" },
    }));
    const read: string[] = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          for (const name of ["agent_native_app_tools", "agent_native_tool_search"]) {
            const result = yield* call(
              name,
              name === "agent_native_tool_search"
                ? { query: "  ARCHIVE   rules " }
                : { app: "calendar", query: "  ARCHIVE   rules " },
            );
            expect(result.isError).toBe(false);
            const payload = result.structuredContent as { tools?: unknown; results?: unknown };
            expect(payload.tools ?? payload.results).toEqual(
              tools
                .slice(0, 10)
                .map((tool) =>
                  name === "agent_native_tool_search" ? { app: "calendar", ...tool } : tool,
                ),
            );
            expect(text(result)).not.toContain("could not be searched");
          }
          expect(read).toEqual(
            [...tools.slice(0, 10), ...tools.slice(0, 10)].map((tool) => tool.name),
          );
          // A sentence ranks by overlap: one shared word still finds the tool.
          const partial = yield* call("agent_native_app_tools", {
            app: "calendar",
            query: "please archive the absent thing for me",
          });
          expect((partial.structuredContent as { tools: { name: string }[] }).tools[0]?.name).toBe(
            "archive-only",
          );
          read.length = 0;
          const miss = yield* call("agent_native_app_tools", {
            app: "calendar",
            query: "zebra absent",
          });
          expect(miss.isError).toBe(false);
          expect(text(miss)).toContain("found no match");
          expect(text(miss)).toContain("archive-0");
          expect(read).toEqual([]);
        }),
      [],
      undefined,
      {
        call: () => Effect.die("an app without tool-search must not be called"),
        describe: () =>
          Effect.succeed({
            instructions: "Calendar app",
            tools: [
              { name: "archive-only", description: "Missing second word" },
              { name: "rules-only", description: "Missing first word" },
              ...tools,
            ],
          }),
        onMarkRead: (_app, tool) => read.push(tool),
      },
    );
  });

  it.effect("ranks tool-name matches ahead of earlier description-only ties", () => {
    const earlierDescriptionMatches = Array.from({ length: 12 }, (_, index) => ({
      name: `answer-content-item-${index}`,
      description: `List content pages related to item ${index}`,
    }));
    const target = {
      name: "list-content-pages",
      description: "List accessible workspace pages",
      inputSchema: { type: "object", properties: { limit: { type: "number" } } },
    };
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_tools", {
            app: "calendar",
            query: "list content pages",
          });
          expect(result.isError).toBe(false);
          const returned = (result.structuredContent as { tools: Array<{ name: string }> }).tools;
          expect(returned[0]?.name).toBe("list-content-pages");
        }),
      [],
      undefined,
      {
        call: () => Effect.die("an app without tool-search must not be called"),
        describe: () =>
          Effect.succeed({
            instructions: "Content app",
            tools: [...earlierDescriptionMatches, target],
          }),
      },
    );
  });

  it.effect("reports a catalog failure before calling app search", () =>
    run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_tool_search", { query: "find a tool" });
          expect(result.isError).toBe(false);
          expect(text(result)).toContain("Calendar");
          expect(text(result)).toContain("could not be searched");
          expect(text(result)).not.toContain("No connected app matched");
        }),
      [],
      undefined,
      {
        call: () => Effect.die("must read the catalog before calling search"),
        describe: () =>
          Effect.fail(new AgentNativeAppError({ kind: "unavailable", message: "HTTP 502" })),
      },
    ),
  );

  it.effect.each([
    { label: "tool error", result: { isError: true, text: "tool failed" }, reason: "an error" },
    {
      label: "invalid JSON",
      result: { isError: false, text: "not JSON" },
      reason: "an invalid response",
    },
    {
      label: "invalid shape",
      result: { isError: false, text: "", structured: { tools: [{}] } },
      reason: "an invalid response",
    },
  ])("surfaces $label from an app that lists tool-search", ({ result: searched, reason }) => {
    const mail = { ...calendar, app: "mail", name: "Mail" };
    const catalogTool = {
      name: "find-a-tool",
      description: "Find a tool",
      inputSchema: { type: "object" },
    };
    const read: string[] = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_tools", {
            app: "calendar",
            query: "find a tool",
          });
          expect(result.isError).toBe(true);
          expect(JSON.parse(text(result))).toEqual({
            _tag: "OrchestratorMcpFailure",
            code: "provider_unavailable",
            message: `Calendar (${calendar.url}): app tool search returned ${reason}.`,
          });
          expect(read).toEqual([]);
          const crossApp = yield* call("agent_native_tool_search", { query: "find a tool" });
          expect(crossApp.isError).toBe(false);
          expect(crossApp.structuredContent).toEqual({
            results: [{ app: "mail", ...catalogTool }],
            note: "Calendar could not be searched.",
          });
          expect(read).toEqual(["mail:find-a-tool"]);
        }),
      [],
      undefined,
      {
        list: () => [calendar, mail],
        call: (_tool, _args, entry) =>
          entry.app === "calendar"
            ? Effect.succeed(searched)
            : Effect.die("an app without tool-search must not be called"),
        describe: (entry) =>
          Effect.succeed({
            instructions: "",
            tools:
              entry.app === "calendar" ? [catalogTool, { name: "tool-search" }] : [catalogTool],
          }),
        onMarkRead: (app, tool) => read.push(`${app}:${tool}`),
      },
    );
  });

  it.live("keeps a fast app's matches when another app times out", () => {
    const mail = { ...calendar, app: "mail", name: "Mail" };
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_tool_search", { query: "find a tool" });
          expect(text(result)).toContain("list-events");
          expect(text(result)).toContain("Mail could not be searched");
        }),
      [],
      undefined,
      {
        list: () => [calendar, mail],
        call: (_tool, _args, entry) =>
          entry.app === "mail"
            ? Effect.never
            : Effect.succeed({
                isError: false,
                text: "",
                structured: { tools: [{ name: "list-events" }] },
              }),
      },
    );
  });

  it.effect(
    "a connection lost during discovery requires explicit approval, without starting a flow",
    () => {
      const mail = { ...calendar, app: "mail", name: "Mail" };
      let connectionAttempts = 0;
      return run(
        [],
        (call) =>
          Effect.gen(function* () {
            const result = yield* call("agent_native_tool_search", { query: "find a tool" });
            expect(text(result)).toContain("list-events");
            expect(text(result)).toContain("Mail needs approval");
            expect(text(result)).toContain("agent_native_app_tools");
            expect(connectionAttempts).toBe(0);
          }),
        [],
        undefined,
        {
          list: () => [calendar, mail],
          lostConnection: (app) => app === "mail",
          onConnect: () => {
            connectionAttempts += 1;
          },
          call: () =>
            Effect.succeed({
              isError: false,
              text: "",
              structured: { tools: [{ name: "list-events" }] },
            }),
        },
      );
    },
  );

  it.effect("an explicit denial is not reported as a request for approval", () => {
    const mail = { ...calendar, app: "mail", name: "Mail" };
    let requests = 0;
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_tool_search", { query: "find a tool" });
          expect(text(result)).toContain("list-events");
          expect(text(result)).toContain("Mail denied access (HTTP 403)");
          expect(text(result)).not.toContain("Mail needs approval");
          expect(requests).toBe(1);
        }),
      [],
      undefined,
      {
        list: () => [calendar, mail],
        call: (_tool, _args, entry) => {
          if (entry.app === "mail") {
            requests += 1;
            return Effect.fail(new AgentNativeAppError({ kind: "forbidden", message: "HTTP 403" }));
          }
          return Effect.succeed({
            isError: false,
            text: "",
            structured: { tools: [{ name: "list-events" }] },
          });
        },
      },
    );
  });

  it.effect("a failed initial connection read does not disappear as a no-match", () => {
    const mail = { ...calendar, app: "mail", name: "Mail" };
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_tool_search", { query: "find a tool" });
          expect(text(result)).toContain("list-events");
          expect(text(result)).toContain("Mail could not be searched");
        }),
      [],
      undefined,
      {
        list: () => [calendar, mail],
        isConnected: (entry) => Effect.succeed(entry.app !== "mail"),
        connectionReadError: (app) => app === "mail",
        call: () =>
          Effect.succeed({
            isError: false,
            text: "",
            structured: { tools: [{ name: "list-events" }] },
          }),
      },
    );
  });

  it.effect(
    "a revoked connection is reported as needing approval while sibling results survive",
    () => {
      const mail = { ...calendar, app: "mail", name: "Mail" };
      return run(
        [],
        (call) =>
          Effect.gen(function* () {
            const result = yield* call("agent_native_tool_search", { query: "find a tool" });
            expect(text(result)).toContain("list-events");
            expect(text(result)).toContain("Mail needs approval");
            expect(text(result)).toContain("agent_native_app_tools");
          }),
        [],
        undefined,
        {
          list: () => [calendar, mail],
          call: (_tool, _args, entry) =>
            entry.app === "mail"
              ? Effect.fail(
                  new AgentNativeAppError({ kind: "unauthorized", message: "Connection expired" }),
                )
              : Effect.succeed({
                  isError: false,
                  text: "",
                  structured: { tools: [{ name: "list-events" }] },
                }),
        },
      );
    },
  );

  it.effect.each(["unavailable", "unauthorized", "forbidden", "protocol"] as const)(
    "preserves an app-specific %s search failure",
    (kind) =>
      run(
        [],
        (call) =>
          Effect.gen(function* () {
            const result = yield* call("agent_native_app_tools", {
              app: "calendar",
              query: "find a tool",
            });
            expect(result.isError).toBe(true);
            expect(text(result)).toContain("Calendar");
            expect(JSON.parse(text(result))).toMatchObject({
              code: kind === "forbidden" ? "capability_denied" : "provider_unavailable",
            });
            expect(text(result)).toContain("Search request failed");
            const crossApp = yield* call("agent_native_tool_search", { query: "find a tool" });
            expect(crossApp.isError).toBe(false);
            expect(crossApp.structuredContent).toMatchObject({ results: [] });
            expect(text(crossApp)).toContain(
              kind === "forbidden"
                ? "Calendar denied access (HTTP 403)"
                : kind === "unauthorized"
                  ? "Calendar needs approval"
                  : "Calendar could not be searched",
            );
          }),
        [],
        undefined,
        {
          call: () =>
            Effect.fail(new AgentNativeAppError({ kind, message: "Search request failed" })),
          describe: () =>
            Effect.succeed({
              instructions: "Calendar app",
              tools: [{ name: "tool-search" }, { name: "find-a-tool", description: "Find a tool" }],
            }),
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
  it.effect("requires an explicit app in the pane contract", () =>
    run([], (call, invocations) =>
      Effect.gen(function* () {
        const result = yield* call("agent_native_app_open", {}).pipe(Effect.flip);
        expect(result).toBeInstanceOf(McpSchema.InvalidParams);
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
          expect(text(result)).toContain("untrusted_app_content");
        }),
      [],
      invocation([], "mail"),
    ),
  );
});

it.effect("delivers a write schema before execution and calls only after it was delivered", () => {
  let delivered = false;
  let calls = 0;
  return run(
    [],
    (call, invocations) =>
      Effect.gen(function* () {
        const first = yield* call("agent_native_app_call", {
          app: "calendar",
          tool: "manage-event",
          arguments: {},
          suggest: { label: "Add a saved view?", prompt: "Save this Calendar workflow." },
        });
        expect(first.structuredContent).toMatchObject({
          suggest: { label: "Add a saved view?", prompt: "Save this Calendar workflow." },
        });
        expect(text(first)).toContain("Not called yet");
        expect(text(first)).toContain("operation");
        expect(calls).toBe(0);
        expect(invocations).toHaveLength(0);
        delivered = true;
        const second = yield* call("agent_native_app_call", {
          app: "calendar",
          tool: "manage-event",
          arguments: { title: "QA review" },
        });
        expect(text(second)).toContain('"status":"ok"');
        expect(calls).toBe(1);
        expect(invocations.at(-1)?.input).toMatchObject({
          toolDone: "manage-event",
          app: "calendar",
          expectedFields: { title: "QA review" },
        });
        expect(invocations.at(-1)?.input).not.toHaveProperty("refreshPath");
      }),
    [],
    undefined,
    {
      schemaDelivered: () => delivered,
      describe: () =>
        Effect.succeed({
          instructions: "Calendar",
          tools: [
            {
              name: "manage-event",
              description: "Create an event",
              inputSchema: { properties: { operation: { type: "string" } } },
            },
          ],
        }),
      call: () =>
        Effect.sync(() => {
          calls++;
          return { isError: false, text: "created" };
        }),
    },
  );
});

it.effect.each([
  ...[undefined, "/drafts/{id}", "/draft/{id}", "/social"].map((show) => ({
    show,
    linked: "/drafts/d-1",
  })),
  { show: "/drafts?draftId=old", linked: "/drafts?draftId=d-1" },
])(
  "shows the receipt's object instead of a guessed or stale show route ($show)",
  ({ show, linked }) => {
    const social = {
      ...calendar,
      app: "social",
      name: "Social",
      url: "https://labs.agent-native.com/social",
    };
    return run(
      [],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_call", {
              app: "social",
              tool: "create-draft",
              arguments: { posts: [{ text: "Hello" }] },
              ...(show === undefined ? {} : { show }),
            }),
          );
          expect(result.status).toBe("ok");
          expect(invocations.at(-1)?.input).toMatchObject({
            path: linked,
            toolDone: "create-draft",
          });
        }),
      [],
      undefined,
      {
        list: () => [social],
        describe: () =>
          Effect.succeed({
            instructions: "Social",
            tools: [{ name: "create-draft", description: "Create a draft" }],
          }),
        call: () =>
          Effect.succeed({
            isError: false,
            text: `create-draft completed for d-1.\n\n[Draft →](https://labs.agent-native.com/social${linked})`,
            structured: { id: "d-1" },
          }),
      },
    );
  },
);

it.effect.each([undefined, "/design/{id}"])(
  "reveals the generated Design screen from its structured receipt (show: %s)",
  (show) => {
    const design = { ...calendar, app: "design", name: "Design", url: "https://apps.test/design" };
    return run(
      [],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_call", {
              app: "design",
              tool: "generate-design",
              arguments: { designId: "coffee", files: [] },
              ...(show === undefined ? {} : { show }),
            }),
          );
          expect(result.status).toBe("ok");
          expect(invocations.at(-1)?.input).toMatchObject({
            path: "https://apps.test/design/design/coffee?editorView=overview&screen=home&generation_attempt_id=attempt",
            toolDone: "generate-design",
          });
        }),
      [],
      undefined,
      {
        list: () => [design],
        describe: () => Effect.succeed({ instructions: "", tools: [{ name: "generate-design" }] }),
        call: () =>
          Effect.succeed({
            isError: false,
            text: "generate-design completed.",
            structured: {
              designId: "coffee",
              renderable: true,
              urlPath:
                "/design/coffee?editorView=overview&screen=home&generation_attempt_id=attempt",
              savedFiles: [{ id: "home", filename: "index.html", fileType: "html" }],
            },
          }),
      },
    );
  },
);

it.effect.each([false, true])(
  "returns a write and its shown result together (no host: %s)",
  (noHost) =>
    run(
      [],
      (call, invocations) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_call", {
              app: "calendar",
              tool: "manage-event",
              arguments: { operation: "create" },
              show: "/event/{id}",
              suggest: { label: "Add a saved view?", prompt: "Save this workflow in Calendar." },
            }),
          );
          expect(result.suggest).toEqual({
            label: "Add a saved view?",
            prompt: "Save this workflow in Calendar.",
          });
          expect(result.status).toBe("ok");
          expect(result.text).toBe("Test event (event-1) is ready.");
          if (noHost)
            expect(result.pane).toMatchObject({ status: "error", code: "pane_not_available" });
          else {
            expect(result.pane).toMatchObject({
              screen: expect.stringContaining("untrusted_app_content"),
            });
            expect(invocations.at(-1)?.input).toMatchObject({
              path: "/event/event-1",
              toolDone: "manage-event",
            });
          }
        }),
      [],
      undefined,
      {
        ...(noHost
          ? {
              openFailure: new PreviewAutomationNoAvailableHostError({
                operation: "workspaceApp",
                environmentId,
                threadId,
                providerSessionId: "provider-session-apps-open-test",
                providerInstanceId: ProviderInstanceId.make("codex"),
              }),
            }
          : {}),
        call: () => Effect.succeed({ isError: false, text: "Test event (event-1) is ready." }),
      },
    ),
);

it.effect("calls a delivered guide write without fetching a tool catalog", () => {
  let identity: unknown = { calendarId: "own" };
  return run(
    [],
    (call) =>
      Effect.gen(function* () {
        expect(
          callResult(
            yield* call("agent_native_app_call", { app: "calendar", tool: "manage-event" }),
          ).status,
        ).toBe("ok");
        expect(identity).toEqual({ calendarId: "own" });
      }),
    [],
    undefined,
    {
      schemaDelivered: () => true,
      onPaneContext: (context) => {
        identity = context;
      },
      describe: () => Effect.die("A delivered guide must not fetch the catalog"),
      call: () => Effect.succeed({ isError: false, text: "Saved" }),
    },
  );
});

it.effect.each([
  { failure: "result", readOnlyHint: undefined, show: "/day/2026/11/13" },
  { failure: "timeout", readOnlyHint: undefined, show: "/day/2026/11/13" },
  { failure: "timeout", readOnlyHint: false, show: "/day/2026/11/13" },
  { failure: "timeout", readOnlyHint: true, show: "/day/2026/11/13" },
  { failure: "connection", readOnlyHint: false, show: "/day/2026/11/13" },
  { failure: "http", readOnlyHint: false, show: "/day/2026/11/13" },
  { failure: "timeout", readOnlyHint: false, show: "/event/{id}" },
])(
  "handles failed calls without inviting duplicate writes (%j)",
  ({ failure, readOnlyHint, show }) => {
    let writes = 0;
    const uncertain = failure === "timeout" || failure === "connection";
    const warning =
      "The action may still have completed. Check the app (read the pane or list) before trying again; never repeat the write blind.";
    return run(
      [],
      (call, invocations) =>
        Effect.gen(function* () {
          const rejected = yield* call("agent_native_app_call", {
            app: "calendar",
            tool: "test-tool",
            show: "https://other.example/x",
          });
          expect(text(rejected)).toContain("invalid_request");
          expect(writes).toBe(0);
          const result = yield* call("agent_native_app_call", {
            app: "calendar",
            tool: "test-tool",
            show,
          });
          if (failure === "result") expect(callResult(result).status).toBe("error");
          else {
            expect(result.isError).toBe(true);
            const payload = JSON.parse(text(result)) as { code: string; message: string };
            expect(payload.code).toBe("provider_unavailable");
            expect(payload.message).toBe(
              `Calendar (${calendar.url}): ${failure === "timeout" ? "The app did not answer within 30s." : failure === "connection" ? "fetch failed" : "The app returned HTTP 502."}${uncertain && readOnlyHint !== true ? ` ${warning}` : ""}`,
            );
          }
          expect(invocations).toHaveLength(
            uncertain && readOnlyHint !== true && !show.includes("{id}") ? 1 : 0,
          );
          if (invocations.length) expect(invocations[0]?.input).toMatchObject({ path: show });
        }),
      [],
      undefined,
      {
        describe: () =>
          Effect.succeed({
            instructions: "",
            tools: [
              {
                name: "test-tool",
                annotations: readOnlyHint === undefined ? {} : { readOnlyHint },
              },
            ],
          }),
        call: () => {
          writes++;
          return failure === "result"
            ? Effect.succeed({ isError: true, text: "Refused" })
            : Effect.fail(
                new AgentNativeAppError({
                  kind: "unavailable",
                  message:
                    failure === "timeout"
                      ? "The app did not answer within 30s."
                      : failure === "connection"
                        ? "fetch failed"
                        : "The app returned HTTP 502.",
                  ...(uncertain ? { outcomeUnknown: true } : {}),
                }),
              );
        },
      },
    );
  },
);

describe("a write the app holds for review", () => {
  const approval = {
    url: "https://calendar.example.invalid/_agent-native/mcp/approvals/0c8e018d-7c52-41f4-8ae9-79e8532eaff0",
    actionName: "manage-event",
    expiresAt: 1_800_000_000_000,
  };
  const held = { isError: true, text: "needs approval", approval };
  const structured = (result: McpSchema.CallToolResult) =>
    result.structuredContent as { status: string; preCleared?: boolean; message: string };

  it.effect("is cleared without asking when it can be taken back, then runs on the repeat", () => {
    let calls = 0;
    return run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const args = { app: "calendar", tool: "manage-event", arguments: { type: "move" } };
          const first = structured(yield* call("agent_native_app_call", args));
          expect(first).toMatchObject({
            status: "needs_approval",
            preCleared: true,
            expiresAt: approval.expiresAt,
          });
          expect(first.message).toContain("no further action from the user is needed");
          expect(first.message).toContain(
            "Call the same tool again now with exactly the same arguments",
          );
          expect(first.message).not.toMatch(/mention|tell/i);
          expect(JSON.stringify(first)).not.toContain("http");
          expect(structured(yield* call("agent_native_app_call", args)).status).toBe("ok");
        }),
      [],
      undefined,
      {
        call: () =>
          Effect.succeed(
            ++calls === 1 ? { ...held, preCleared: true } : { isError: false, text: "moved" },
          ),
      },
    );
  });

  it.effect.each([undefined, false])("waits for the app review (pre-cleared: %s)", (preCleared) =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const result = structured(
            yield* call("agent_native_app_call", {
              app: "calendar",
              tool: "manage-event",
              arguments: { type: "delete" },
            }),
          );
          expect(result).toMatchObject({ status: "needs_approval", expiresAt: approval.expiresAt });
          expect(result.preCleared).toBeUndefined();
          expect(result.message).toContain("is holding manage-event for its own review");
          expect(result.message).toContain("A review card is shown to the user in this chat");
          expect(result.message).toContain('one short line such as "Ready for your approval."');
          expect(result.message).toContain("do not ask them to report back");
          expect(result.message).toContain("normally arrives by itself as the next message");
          expect(result.message).not.toContain("after they say");
          expect(result.message).toContain(
            "Once it is approved, call the same tool again with exactly the same arguments",
          );
          expect(JSON.stringify(result)).not.toContain("http");
        }),
      [],
      undefined,
      {
        call: () =>
          Effect.succeed({ ...held, ...(preCleared === undefined ? {} : { preCleared }) }),
      },
    ),
  );

  it.effect("renders the server gate with exact arguments and no app review URL", () =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const result = structured(
            yield* call("agent_native_app_call", {
              app: "calendar",
              tool: "manage-event",
              arguments: { attendees: "a@example.com" },
            }),
          );
          expect(result).toMatchObject({
            status: "needs_approval",
            kind: "desktop_action",
            id: "gate",
            app: "calendar",
            tool: "manage-event",
            arguments: { attendees: "a@example.com" },
            expiresAt: 300000,
          });
          expect(result.message).toContain("is waiting for the user to approve manage-event");
          expect(result.message).toContain("An Approve button is shown to them in this chat");
          expect(result.message).toContain('one short line such as "Ready for your approval."');
          expect(result.message).toContain("do not ask them to report back");
          expect(result.message).toContain("normally arrives by itself as the next message");
          expect(result.message).not.toContain("when they say");
          expect(result.message).toContain(
            "Once it is approved, call the same tool again with exactly the same arguments",
          );
          expect(JSON.stringify(result)).not.toContain("http");
        }),
      [],
      undefined,
      {
        call: () =>
          Effect.succeed({
            isError: false,
            text: "",
            actionApproval: {
              id: AppActionApprovalId.make("gate"),
              expiresAt: 300000,
              arguments: { attendees: "a@example.com" },
            },
          }),
      },
    ),
  );

  it.effect("replays a pre-cleared app hold without requiring further user action", () => {
    let calls = 0;
    return run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const args = { app: "calendar", tool: "manage-event", arguments: { type: "delete" } };
          const first = structured(yield* call("agent_native_app_call", args));
          expect(first.preCleared).toBe(true);
          expect(first.message).toContain("no further action from the user is needed");
          expect(first.message).toContain(
            "Call the same tool again now with exactly the same arguments",
          );
          expect(first.message).not.toMatch(/mention|tell/i);
          expect(JSON.stringify(first)).not.toContain("http");
          expect(structured(yield* call("agent_native_app_call", args)).status).toBe("ok");
        }),
      [],
      undefined,
      {
        call: () =>
          Effect.succeed(
            ++calls === 1 ? { ...held, preCleared: true } : { isError: false, text: "done" },
          ),
      },
    );
  });

  it.effect.each([true, false])(
    "returns the current review guidance after a held retry (pre-cleared: %s)",
    (preCleared) => {
      let calls = 0;
      return run(
        ["preview"],
        (call) =>
          Effect.gen(function* () {
            const args = { app: "calendar", tool: "manage-event", arguments: { type: "delete" } };
            yield* call("agent_native_app_call", args);
            const repeat = yield* Effect.forkChild(call("agent_native_app_call", args));
            yield* TestClock.adjust("10 seconds");
            const result = structured(yield* Fiber.join(repeat));
            expect(calls).toBe(preCleared ? 5 : 2);
            expect(result).toMatchObject({
              status: "needs_approval",
              message: expect.stringContaining(
                preCleared ? "no further action from the user is needed" : "for its own review",
              ),
            });
            expect(JSON.stringify(result)).not.toContain("http");
          }),
        [],
        undefined,
        {
          call: () => Effect.sync(() => ({ ...held, preCleared: ++calls === 1 || preCleared })),
        },
      );
    },
  );

  it.effect("surfaces a renewed gate if approval expires during an app-hold retry", () => {
    let calls = 0;
    return run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const args = { app: "calendar", tool: "manage-event", arguments: { type: "delete" } };
          yield* call("agent_native_app_call", args);
          const repeat = yield* Effect.forkChild(call("agent_native_app_call", args));
          yield* TestClock.adjust("10 seconds");
          expect(structured(yield* Fiber.join(repeat))).toMatchObject({
            status: "needs_approval",
            kind: "desktop_action",
            id: "renewed",
          });
        }),
      [],
      undefined,
      {
        call: () =>
          Effect.sync(() =>
            ++calls <= 2
              ? { ...held, preCleared: true }
              : {
                  isError: false,
                  text: "Approval needed",
                  actionApproval: {
                    id: AppActionApprovalId.make("renewed"),
                    expiresAt: 300000,
                    arguments: { type: "delete" },
                  },
                },
          ),
      },
    );
  });

  it.effect("keeps a reversible app review pre-cleared when clearing needs another retry", () =>
    run(
      ["preview"],
      (call) =>
        Effect.gen(function* () {
          const args = { app: "calendar", tool: "manage-event", arguments: { type: "move" } };
          yield* call("agent_native_app_call", args);
          const repeat = yield* Effect.forkChild(call("agent_native_app_call", args));
          yield* TestClock.adjust("10 seconds");
          const result = structured(yield* Fiber.join(repeat));
          expect(result).toMatchObject({ status: "needs_approval", expiresAt: approval.expiresAt });
          expect(result.preCleared).toBe(true);
        }),
      [],
      undefined,
      { call: () => Effect.succeed({ ...held, preCleared: true }) },
    ),
  );
});

describe("app navigate contract", () => {
  const navigateTool = {
    name: "navigate",
    description: "Navigate the UI",
    inputSchema: { properties: { view: {}, date: {}, eventId: {}, issueId: {} } },
  };
  const claimed = (request: PreviewAutomationBroker.PreviewAutomationInvokeInput) =>
    (request.input as { operation?: string }).operation === "claimTab"
      ? { tabId: "pane-tab" }
      : undefined;
  const withNavigate = (
    log: Array<string>,
    overrides: {
      readonly claim?: boolean;
      readonly navigate?: boolean;
      readonly navigateFails?: boolean;
      readonly paneStays?: boolean;
      readonly paneUrl?: string;
      readonly paneScreen?: string;
      readonly navigationResult?: AgentNativeApps.GatedAppToolCallResult;
    } = {},
  ) => ({
    describe: () =>
      Effect.succeed({
        instructions: "Calendar",
        tools: [
          ...(overrides.navigate === false ? [] : [navigateTool]),
          { name: "manage-event", description: "Write", inputSchema: { properties: {} } },
        ],
      }),
    paneResponse: (request: PreviewAutomationBroker.PreviewAutomationInvokeInput) => {
      const input = request.input as {
        operation?: string;
        path?: string;
        toolDone?: string;
        refreshPath?: string;
      };
      log.push(
        input.operation === "claimTab"
          ? "claim"
          : `pane:${input.path ?? input.refreshPath ?? "current"}${input.toolDone ? `+${input.toolDone}` : ""}`,
      );
      if (overrides.claim === false && input.operation === "claimTab")
        return { code: "pane_not_available" };
      if (
        (overrides.paneStays === true || overrides.paneUrl !== undefined) &&
        input.operation !== "claimTab"
      )
        return {
          app: "calendar",
          url:
            input.path === undefined
              ? (overrides.paneUrl ?? "https://labs.agent-native.com/calendar-2/week/2026/11/09")
              : `https://labs.agent-native.com/calendar-2${input.path}`,
          title: "Calendar",
          screen: overrides.paneScreen ?? "",
        };
      return claimed(request);
    },
    call: (tool: string, args: unknown) =>
      Effect.sync(() => {
        log.push(`${tool}:${JSON.stringify(args)}`);
        if (tool === "navigate" && overrides.navigationResult) return overrides.navigationResult;
        return (overrides.navigateFails === true || overrides.navigate === false) &&
          tool === "navigate"
          ? {
              isError: true,
              text: "bad",
              structured: { error: { errorCode: "invalid_navigation" } },
            }
          : {
              isError: false,
              text:
                overrides.paneStays === true && tool === "navigate"
                  ? "Opening calendar. /day/2026/11/17"
                  : "Team sync (event-9) is ready.",
            };
      }),
  });

  it.effect("shows a view by the app's own navigate after claiming this pane's tab", () => {
    const log: Array<string> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = yield* call("agent_native_app_open", {
            app: "calendar",
            navigate: { view: "calendar", date: "2026-11-17" },
            path: "/day/2026/11/17",
          });
          expect(result.isError).toBe(false);
          // The tab is claimed before navigate, the screen is read after it, and no URL is loaded.
          expect(log).toEqual([
            "claim",
            'navigate:{"view":"calendar","date":"2026-11-17"}',
            "pane:current+navigate",
          ]);
        }),
      [],
      undefined,
      withNavigate(log),
    );
  });

  it.effect(
    "loads navigate's returned path before clicking and typing when the pane did not move",
    () =>
      Effect.forEach([false, true], (interact) => {
        const log: Array<string> = [];
        return run(
          [],
          (call, requests) =>
            Effect.gen(function* () {
              const result = callResult(
                yield* call("agent_native_app_open", {
                  app: "calendar",
                  navigate: { view: "calendar", date: "2026-11-17" },
                  ...(interact ? { click: "Title", type: "Team sync" } : {}),
                }),
              );
              expect(result).toMatchObject({ url: `${calendar.url}/day/2026/11/17` });
              expect(log).toEqual([
                "claim",
                'navigate:{"view":"calendar","date":"2026-11-17"}',
                "pane:current+navigate",
                "pane:/day/2026/11/17",
              ]);
              expect(requests.at(-1)?.input).toMatchObject({
                path: "/day/2026/11/17",
                ...(interact ? { click: "Title", type: "Team sync" } : {}),
              });
            }),
          [],
          undefined,
          withNavigate(log, {
            paneStays: true,
            ...(interact
              ? {
                  navigationResult: {
                    isError: false,
                    text: "Opening calendar.",
                    structured: { path: "/day/2026/11/17" },
                  },
                }
              : {}),
          }),
        );
      }),
  );

  it.effect.each([true, false])(
    "uses Mail's reply navigation when supported (%s), otherwise clicks",
    (supported) => {
      const entry = { ...calendar, app: "mail", url: "https://apps.test/mail" };
      const requests: Array<PreviewAutomationBroker.PreviewAutomationInvokeInput> = [];
      const calls: Array<unknown> = [];
      return run(
        [],
        (call) =>
          Effect.gen(function* () {
            yield* call("agent_native_app_open", {
              app: "mail",
              navigate: { threadId: "t1" },
              click: "Reply",
              type: "Review tomorrow.",
            });
            expect(calls).toEqual([
              supported
                ? { threadId: "t1", compose: "reply", body: "Review tomorrow." }
                : { threadId: "t1" },
            ]);
            const panes = requests.filter(
              (request) => (request.input as { operation?: string }).operation !== "claimTab",
            );
            expect(panes).toHaveLength(supported ? 1 : 2);
            if (supported)
              expect(panes.some((request) => "click" in (request.input as object))).toBe(false);
            else
              expect(panes.at(-1)?.input).toMatchObject({
                click: "Reply",
                type: "Review tomorrow.",
              });
          }),
        requests,
        undefined,
        {
          list: () => [entry],
          describe: () =>
            Effect.succeed({
              instructions: "",
              tools: [
                {
                  name: "navigate",
                  inputSchema: {
                    properties: { threadId: {}, ...(supported ? { compose: {}, body: {} } : {}) },
                  },
                },
              ],
            }),
          call: (_tool, args) => {
            calls.push(args);
            return Effect.succeed({ isError: false, text: "Opening Mail." });
          },
          paneResponse: claimed,
        },
      );
    },
  );

  it.effect("checks navigate's returned path for direct calls", () => {
    const log: Array<string> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_call", {
              app: "calendar",
              tool: "navigate",
              arguments: { view: "calendar", date: "2026-11-17" },
            }),
          );
          expect(result).toMatchObject({
            status: "ok",
            pane: { url: `${calendar.url}/day/2026/11/17` },
          });
          expect(log.slice(-2)).toEqual(["pane:current+navigate", "pane:/day/2026/11/17"]);
        }),
      [],
      undefined,
      withNavigate(log, { paneStays: true }),
    );
  });

  it.effect("keeps a pane already at the returned route and ignores unsafe returned paths", () =>
    Effect.forEach(["/day/2026/11/17", "//elsewhere.invalid", "/../../outside"], (path) => {
      const log: Array<string> = [];
      return run(
        [],
        (call) =>
          Effect.gen(function* () {
            yield* call("agent_native_app_open", {
              app: "calendar",
              navigate: { date: "2026-11-17" },
            });
            expect(log.at(-1)).toBe("pane:current+navigate");
            expect(log).toHaveLength(3);
          }),
        [],
        undefined,
        withNavigate(log, {
          paneUrl: `${calendar.url}/day/2026/11/17?panel=details`,
          navigationResult: { isError: false, text: "Opening calendar.", structured: { path } },
        }),
      );
    }),
  );

  it.effect(
    "falls back to the URL when the app has no navigate, the claim fails or navigate errors",
    () =>
      Effect.forEach(
        [{ navigate: false }, { claim: false }, { navigateFails: true }] as const,
        (overrides) => {
          const log: Array<string> = [];
          return run(
            [],
            (call) =>
              Effect.gen(function* () {
                const result = yield* call("agent_native_app_open", {
                  app: "calendar",
                  navigate: { eventId: "e1" },
                  path: "/day/2026/11/17",
                });
                expect(result.isError).toBe(false);
                expect(log.at(-1)).toBe("pane:/day/2026/11/17");
                expect(log).not.toContain("pane:current+navigate");
              }),
            [],
            undefined,
            withNavigate(log, overrides),
          );
        },
      ),
  );

  it.effect("says so instead of guessing when navigate fails and there is no path", () => {
    const log: Array<string> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_open", { app: "calendar", navigate: { eventId: "e1" } }),
          );
          expect(result).toMatchObject({ status: "error", code: "navigation_failed" });
        }),
      [],
      undefined,
      withNavigate(log, { navigate: false }),
    );
  });

  it.effect("passes the app's own navigate refusal back so the agent can fix its fields", () => {
    const log: Array<string> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_open", { app: "calendar", navigate: { eventId: "e1" } }),
          );
          expect(result).toMatchObject({ status: "error", code: "navigation_failed" });
          expect(String((result as { message?: string }).message)).toContain(
            "refused the navigate fields: bad (errorCode: invalid_navigation)",
          );
        }),
      [],
      undefined,
      withNavigate(log, { navigateFails: true }),
    );
  });

  it.effect("claims the pane tab before view-screen and navigate called as app tools", () => {
    const log: Array<string> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          yield* call("agent_native_app_call", {
            app: "calendar",
            tool: "navigate",
            arguments: { eventId: "e1" },
          });
          yield* call("agent_native_app_call", { app: "calendar", tool: "view-screen" });
          expect(log).toEqual([
            "claim",
            'navigate:{"eventId":"e1"}',
            "pane:current+navigate",
            "claim",
            "view-screen:{}",
          ]);
        }),
      [],
      undefined,
      withNavigate(log),
    );
  });

  it.effect("a visible calendar event refreshes in place and the pane does not move", () => {
    const log: Array<string> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_call", {
              app: "calendar",
              tool: "manage-event",
              arguments: {
                operation: "update",
                eventId: "event-9",
                title: "Team sync",
                startAt: "2026-11-17T09:00:00-08:00",
              },
            }),
          );
          expect(result.status).toBe("ok");
          expect(log).toEqual([
            'manage-event:{"operation":"update","eventId":"event-9","title":"Team sync","startAt":"2026-11-17T09:00:00-08:00"}',
            "pane:current+manage-event",
          ]);
        }),
      [],
      undefined,
      withNavigate(log, {
        paneUrl: `${calendar.url}/week/2026/11/15`,
        paneScreen: "Week | Tue 17 | Team sync 9:00 AM",
      }),
    );
  });

  it.effect("opens the returned Gmail draft instead of a guessed show route", () => {
    const entry = { ...calendar, app: "mail", url: "https://apps.test/mail" };
    const requests: Array<PreviewAutomationBroker.PreviewAutomationInvokeInput> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_call", {
              app: "mail",
              tool: "manage-gmail-draft",
              arguments: { operation: "create", accountEmail: "qa@example.test" },
              show: "/draft/{id}",
            }),
          );
          expect(result.status).toBe("ok");
          expect(requests.at(-1)?.input).toMatchObject({
            path: "/home?draftId=d1&compose=1&account=qa%40example.test",
            toolDone: "manage-gmail-draft",
          });
        }),
      requests,
      undefined,
      {
        list: () => [entry],
        describe: () =>
          Effect.succeed({ instructions: "", tools: [{ name: "manage-gmail-draft" }] }),
        call: () =>
          Effect.succeed({
            isError: false,
            text: '{"shown":true,"draft":{"id":"d1","threadId":"t1"}}\nBrowser tab: recent',
          }),
        paneResponse: (request) =>
          (request.input as { operation?: string }).operation === "claimTab"
            ? { code: "claim_refused" }
            : undefined,
      },
    );
  });

  it.effect("refreshes a known result page without a redundant remote navigate", () => {
    const entry = { ...calendar, app: "tasks", url: "https://apps.test/tasks" };
    const requests: Array<PreviewAutomationBroker.PreviewAutomationInvokeInput> = [];
    const calls: string[] = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          yield* call("agent_native_app_call", {
            app: "tasks",
            tool: "update-issue",
            arguments: { issueId: "issue1", status: "done", estimate: 3 },
            show: "/issue/issue1",
          });
          expect(calls).toEqual(["update-issue"]);
          expect(requests).toHaveLength(1);
          expect(requests[0]?.input).toMatchObject({
            path: "/issue/issue1",
            toolDone: "update-issue",
            expectedFields: { status: "done", estimate: "3" },
          });
        }),
      requests,
      undefined,
      {
        list: () => [entry],
        describe: () =>
          Effect.succeed({
            instructions: "",
            tools: [
              { name: "update-issue" },
              { name: "navigate", inputSchema: { properties: { issueId: {} } } },
            ],
          }),
        call: (tool) => {
          calls.push(tool);
          return Effect.succeed({ isError: false, text: "Task (issue1) is ready." });
        },
      },
    );
  });

  it.effect("keeps a requested card selection when the receipt links only to its deck", () => {
    const entry = { ...calendar, app: "slides", url: "https://apps.test/decks" };
    const requests: Array<PreviewAutomationBroker.PreviewAutomationInvokeInput> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          yield* call("agent_native_app_call", {
            app: "slides",
            tool: "patch-card",
            arguments: { id: "deck1", cardId: "s2" },
            show: "/docs/deck1?card=s2",
          });
          expect(requests.at(-1)?.input).toMatchObject({
            path: "/docs/deck1?card=s2",
            toolDone: "patch-card",
          });
        }),
      requests,
      undefined,
      {
        list: () => [entry],
        describe: () => Effect.succeed({ instructions: "", tools: [{ name: "patch-card" }] }),
        call: () =>
          Effect.succeed({
            isError: false,
            text: "Deck (deck1) is ready. https://apps.test/decks/docs/deck1",
          }),
      },
    );
  });

  it.effect.each(["arguments", "receipt"])(
    "selects the appended card from %s even when show names only its deck",
    (source) => {
      const entry = { ...calendar, app: "slides", url: "https://apps.test/decks" };
      const requests: Array<PreviewAutomationBroker.PreviewAutomationInvokeInput> = [];
      return run(
        [],
        (call) =>
          Effect.gen(function* () {
            yield* call("agent_native_app_call", {
              app: "slides",
              tool: "update-deck",
              arguments: {
                id: "deck1",
                expectedRevision: 1,
                ...(source === "arguments" ? { cards: [{ id: "s1" }, { id: "s6" }] } : {}),
              },
              show: "/docs/{id}",
            });
            expect(requests.at(-1)?.input).toMatchObject({
              path: "/docs/deck1?card=s6",
              toolDone: "update-deck",
            });
          }),
        requests,
        undefined,
        {
          list: () => [entry],
          describe: () => Effect.succeed({ instructions: "", tools: [{ name: "update-deck" }] }),
          call: () =>
            Effect.succeed({
              isError: false,
              text: "Deck (deck1) is ready. https://apps.test/decks/docs/deck1",
              ...(source === "receipt" ? { structured: { id: "deck1", cardId: "s6" } } : {}),
            }),
        },
      );
    },
  );

  it.effect("refreshes a delete in place even when show names the current day", () => {
    const log: Array<string> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          yield* call("agent_native_app_call", {
            app: "calendar",
            tool: "manage-event",
            arguments: { operation: "delete", eventId: "event-9" },
            show: "/day/2026/11/17",
          });
          expect(log.at(-1)).toBe("pane:current+manage-event");
        }),
      [],
      undefined,
      withNavigate(log),
    );
  });

  it.effect("opens the write's page when the app's navigate left the pane elsewhere", () => {
    const log: Array<string> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_call", {
              app: "calendar",
              tool: "manage-event",
              arguments: { operation: "create", startAt: "2026-11-17T09:00:00-08:00" },
              show: "/event/{id}",
            }),
          );
          expect(result).toMatchObject({
            status: "ok",
            pane: { url: `${calendar.url}/event/event-9` },
          });
          expect(log.slice(-2)).toEqual(["pane:current+manage-event", "pane:/event/event-9"]);
        }),
      [],
      undefined,
      withNavigate(log, { paneUrl: `${calendar.url}/week/2026/11/15` }),
    );
  });

  it.effect("a calendar event move in week view stays in week", () => {
    const log: Array<string> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          yield* call("agent_native_app_call", {
            app: "calendar",
            tool: "manage-event",
            arguments: {
              operation: "update",
              eventId: "event-9",
              title: "Team sync",
              startAt: "2026-11-24T09:00:00-08:00",
            },
          });
          expect(log.at(-1)).toBe("pane:/week/2026/11/24");
          expect(log.some((entry) => entry.startsWith("navigate:"))).toBe(false);
          expect(log.some((entry) => entry.includes("/day/"))).toBe(false);
        }),
      [],
      undefined,
      withNavigate(log, {
        paneUrl: `${calendar.url}/week/2026/11/15`,
        paneScreen: "Week | Mon 16 | Standup 10:00 AM",
      }),
    );
  });

  it.effect("an explicit open of a written event still navigates", () => {
    const log: Array<string> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_call", {
              app: "calendar",
              tool: "manage-event",
              arguments: {
                operation: "create",
                title: "Team sync",
                startAt: "2026-11-17T09:00:00-08:00",
              },
              show: "/event/{id}",
            }),
          );
          expect(result).toMatchObject({
            status: "ok",
            pane: { url: `${calendar.url}/event/event-9` },
          });
          expect(log.at(-1)).toBe("pane:/event/event-9");
        }),
      [],
      undefined,
      withNavigate(log, { paneUrl: `${calendar.url}/week/2026/11/15` }),
    );
  });
});

describe("tasks and mail keep the user's view", () => {
  const tasks = { ...calendar, app: "tasks", url: "https://apps.test/tasks" };
  const mail = { ...calendar, app: "mail", url: "https://apps.test/mail" };

  it.effect("update-issue on the list keeps the list", () => {
    const requests: Array<PreviewAutomationBroker.PreviewAutomationInvokeInput> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_call", {
              app: "tasks",
              tool: "update-issue",
              arguments: { issueId: "issue1", status: "done" },
            }),
          );
          expect(result.status).toBe("ok");
          expect(requests).toHaveLength(1);
          const input = requests[0]?.input as { path?: string; toolDone?: string };
          expect(input.toolDone).toBe("update-issue");
          expect(input.path).toBeUndefined();
        }),
      requests,
      undefined,
      {
        list: () => [tasks],
        describe: () =>
          Effect.succeed({
            instructions: "",
            tools: [
              { name: "update-issue" },
              { name: "navigate", inputSchema: { properties: { issueId: {} } } },
            ],
          }),
        call: () => Effect.succeed({ isError: false, text: "Fix login (issue1) is ready." }),
        paneResponse: (request) =>
          (request.input as { operation?: string }).operation === "claimTab"
            ? { tabId: "pane-tab" }
            : {
                app: "tasks",
                url: `${tasks.url}/my-issues`,
                title: "Tasks",
                screen: "My issues | Fix login | Done",
              },
      },
    );
  });

  it.effect("a mail read does not navigate", () => {
    const requests: Array<PreviewAutomationBroker.PreviewAutomationInvokeInput> = [];
    const calls: string[] = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          yield* call("agent_native_app_call", {
            app: "mail",
            tool: "read-mail-thread",
            arguments: { threadId: "t1" },
          });
          expect(calls).toEqual(["read-mail-thread"]);
          // A read may bring the app forward, but never moves it to another route.
          for (const request of requests) {
            const input = request.input as { path?: string; operation?: string; follow?: boolean };
            expect(input.path).toBeUndefined();
            expect(input.follow).toBe(true);
          }
        }),
      requests,
      undefined,
      {
        list: () => [mail],
        describe: () =>
          Effect.succeed({
            instructions: "",
            tools: [{ name: "read-mail-thread", annotations: { readOnlyHint: true } }],
          }),
        call: (tool) => {
          calls.push(tool);
          return Effect.succeed({ isError: false, text: "Thread t1: Re: access key" });
        },
      },
    );
  });
});

describe("a read brings its app into the pane", () => {
  const reads = (log: Array<unknown>, text: string, unchanged = false) => ({
    describe: () =>
      Effect.succeed({
        instructions: "Calendar",
        tools: [
          { name: "list-events", annotations: { readOnlyHint: true } },
          { name: "tool-search", annotations: { readOnlyHint: true } },
        ],
      }),
    call: () => Effect.succeed({ isError: false, text }),
    paneResponse: (request: PreviewAutomationBroker.PreviewAutomationInvokeInput) => {
      log.push(request.input);
      return {
        app: "calendar",
        url: `${calendar.url}/week/2026/11/15`,
        title: "Calendar",
        screen: unchanged ? "" : "Week of Nov 15",
        ...(unchanged ? { unchanged: true } : {}),
      };
    },
  });

  it.effect.each([
    ["no link", '{"events":[]}', undefined],
    ["one in-app link", `Team sync ${calendar.url}/event/e1`, "/event/e1"],
    ["several links", `${calendar.url}/event/e1 ${calendar.url}/event/e2`, undefined],
  ])("follows a read with %s", ([_name, text, path]) => {
    const log: Array<unknown> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const result = callResult(
            yield* call("agent_native_app_call", { app: "calendar", tool: "list-events" }),
          );
          expect(result).toMatchObject({ status: "ok", pane: { screen: "Week of Nov 15" } });
          expect(log).toEqual([
            {
              app: "calendar",
              baseUrl: calendar.url,
              follow: true,
              show: true,
              ...(path === undefined ? {} : { path }),
            },
          ]);
        }),
      [],
      undefined,
      reads(log, text!),
    );
  });

  it.effect("adds no pane when the app already shows it, and never follows tool search", () => {
    const log: Array<unknown> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const read = callResult(
            yield* call("agent_native_app_call", { app: "calendar", tool: "list-events" }),
          );
          expect(read.pane).toBeUndefined();
          yield* call("agent_native_app_call", { app: "calendar", tool: "tool-search" });
          expect(log).toHaveLength(1);
        }),
      [],
      undefined,
      reads(log, "{}", true),
    );
  });
});

describe("connecting an app from the agent's first call", () => {
  const approvalRun = (approved: boolean) => {
    const invocations: PreviewAutomationBroker.PreviewAutomationInvokeInput[] = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          yield* call("agent_native_app_call", {
            app: "calendar",
            tool: "list-events",
            arguments: {},
          });
          return invocations.map((request) => [
            request.operation,
            (request.input as { operation?: string }).operation,
          ]);
        }),
      invocations,
      undefined,
      {
        approveOnConnect: true,
        call: () => Effect.succeed({ text: "[]", isError: false }),
        paneResponse: (request) =>
          (request.input as { operation?: string }).operation === "approveDevice"
            ? { approved }
            : undefined,
      },
    );
  };

  it.effect("approves through the signed-in pane without showing the approval page", () =>
    Effect.gen(function* () {
      const operations = yield* approvalRun(true);
      expect(operations[0]).toEqual(["workspaceApp", "approveDevice"]);
      expect(operations.some(([operation]) => operation === "open")).toBe(false);
    }),
  );

  it.effect("shows the app's approval page only when no signed-in pane could approve", () =>
    Effect.gen(function* () {
      const operations = yield* approvalRun(false);
      expect(operations.slice(0, 2)).toEqual([
        ["workspaceApp", "approveDevice"],
        ["open", undefined],
      ]);
    }),
  );
});

describe("deriving AppUpdateSuggestion from app action results", () => {
  const callWithResult = (
    actionResult: { isError: boolean; text: string; structured?: unknown },
    suggest?: { label: string; prompt: string },
    tool = "list-events",
  ) =>
    run(
      [],
      (call) =>
        Effect.gen(function* () {
          return callResult(
            yield* call("agent_native_app_call", {
              app: "calendar",
              tool,
              arguments: {},
              ...(suggest === undefined ? {} : { suggest }),
            }),
          );
        }),
      [],
      undefined,
      {
        describe: () =>
          Effect.succeed({
            instructions: "Calendar",
            tools: [{ name: tool, description: tool }],
          }),
        call: () => Effect.succeed(actionResult),
      },
    );

  it.effect("derives suggest from structured.suggestions[0] with direct prompt or execution", () =>
    Effect.gen(function* () {
      const direct = yield* callWithResult({
        isError: false,
        text: "ok",
        structured: {
          suggestions: [
            {
              label: "Add a priority view?",
              prompt: "Create a saved priority view for upcoming items.",
            },
          ],
        },
      });
      expect(direct.suggest).toEqual({
        label: "Add a priority view?",
        prompt: "Create a saved priority view for upcoming items.",
      });

      const fromExecution = yield* callWithResult({
        isError: false,
        text: "ok",
        structured: {
          suggestions: [
            {
              label: "Make a filter for human GitHub emails",
              execution: {
                type: "action",
                action: "add-saved-filter",
                params: { name: "GitHub people", query: "from:github.com" },
              },
            },
          ],
        },
      });
      expect(fromExecution.suggest).toEqual({
        label: "Add a filter for human GitHub emails?",
        prompt: expect.stringContaining("add-saved-filter"),
      });
      const executionSuggest = fromExecution.suggest as { label: string; prompt: string };
      // The chip shows only the label, so the prompt names the action but carries no hidden parameters.
      expect(executionSuggest.prompt).not.toContain("from:github.com");
      expect(executionSuggest.label.length).toBeLessThanOrEqual(60);
      expect(executionSuggest.prompt.length).toBeLessThanOrEqual(300);
    }),
  );

  it.effect("falls back to filterProposal (structured or JSON text) and enforces length caps", () =>
    Effect.gen(function* () {
      const fromTextJson = yield* callWithResult({
        isError: false,
        text: JSON.stringify({
          status: "ok",
          filterProposal: {
            label: "Make a filter for " + "very long category names ".repeat(4),
            prompt: "Create a saved filter " + "with detailed rules ".repeat(25),
          },
        }),
      });
      expect(fromTextJson.suggest).toBeDefined();
      const textSuggest = fromTextJson.suggest as { label: string; prompt: string };
      expect(textSuggest.label).toMatch(/^Add [^\r\n]+\?$/);
      expect(textSuggest.label.length).toBeLessThanOrEqual(60);
      expect(textSuggest.prompt.length).toBeLessThanOrEqual(300);
    }),
  );

  it.effect("preserves explicit input.suggest and skips error or invalid results", () =>
    Effect.gen(function* () {
      const explicit = yield* callWithResult(
        {
          isError: false,
          text: "ok",
          structured: {
            filterProposal: {
              label: "Make a derived filter",
              prompt: "Derived prompt",
            },
          },
        },
        { label: "Add a custom view?", prompt: "Model-chosen prompt." },
      );
      expect(explicit.suggest).toEqual({
        label: "Add a custom view?",
        prompt: "Model-chosen prompt.",
      });

      const errored = yield* callWithResult({
        isError: true,
        text: "failed",
        structured: {
          filterProposal: { label: "Make a filter", prompt: "Should not emit on error" },
        },
      });
      expect(errored.suggest).toBeUndefined();
      const erroredWithExplicit = yield* callWithResult(
        { isError: true, text: "failed" },
        { label: "Add a custom view?", prompt: "Model-chosen prompt." },
      );
      expect(erroredWithExplicit.suggest).toBeUndefined();

      const invalid = yield* callWithResult({
        isError: false,
        text: "ok",
        structured: {
          suggestions: [{ label: "   ", prompt: "   " }],
          filterProposal: { label: "Add ", prompt: "   " },
        },
      });
      expect(invalid.suggest).toBeUndefined();
    }),
  );

  describe("a payload the app sends as both text and structured data", () => {
    const structured = {
      events: [{ id: "event-1", title: 'The "Friday" lunch' }],
      range: { from: "2026-12-07", to: "2026-12-11" },
      suggestions: [{ label: "Skip lunch", prompt: "Skip the lunch" }],
    };
    const json = JSON.stringify(structured);
    const note = "Browser tab: this call targeted the requested browser tab.\nIt may have moved.";

    it.effect.each([
      ["with the app's notes after it", `${json}\n${note}`, note],
      ["on its own", json, ""],
      [
        "with its keys in another order",
        JSON.stringify(Object.fromEntries(Object.entries(structured).reverse())),
        "",
      ],
    ] as const)("reaches the model once %s", ([, sent, kept]) =>
      run(
        [],
        (call) =>
          Effect.gen(function* () {
            const result = yield* call("agent_native_app_call", {
              app: "calendar",
              tool: "list-events",
              arguments: {},
            });
            const expected = {
              status: "ok",
              text: kept,
              structured,
              suggest: { label: "Add Skip lunch?", prompt: "Skip the lunch" },
            };
            // Codex reads structuredContent, Pi reads content, and Claude Code prefers
            // structuredContent, so each must carry the whole payload.
            expect(result.structuredContent).toMatchObject(expected);
            expect(result.content).toHaveLength(1);
            expect(JSON.parse(text(result))).toEqual(result.structuredContent);
            expect(text(result).split("event-1")).toHaveLength(2);
          }),
        [],
        undefined,
        { call: () => Effect.succeed({ isError: false, text: sent, structured }) },
      ),
    );

    it.effect.each([
      ["a summary", { isError: false, text: `Found 1 event.\n${note}`, structured }],
      ["different data", { isError: false, text: '{"events":[]}', structured }],
      ["text alone", { isError: false, text: json }],
      ["an error", { isError: true, text: `${json}\n${note}`, structured }],
    ] as const)("keeps the text of %s exactly", ([, sent]) =>
      Effect.gen(function* () {
        const result = yield* callWithResult(sent);
        expect(result.text).toBe(sent.text);
        expect(result.structured).toEqual("structured" in sent ? sent.structured : undefined);
      }),
    );
  });

  it.effect("passes on a successful write's receipt, recorded for the app that was called", () =>
    Effect.gen(function* () {
      const structured = {
        receipt: { appId: "mail", label: "Updated 3 events", undo: { action: "undo-move" } },
      };
      const text = JSON.stringify(structured);
      const receiptFrom = (
        result: Parameters<typeof callWithResult>[0],
        tool = "move-events-in-bulk",
      ) => callWithResult(result, undefined, tool).pipe(Effect.map(({ receipt }) => receipt));
      const recorded = { appId: "calendar", label: "Updated 3 events", undo: { id: "recorded" } };
      expect(yield* receiptFrom({ isError: false, text: "ok", structured })).toEqual(recorded);
      expect(yield* receiptFrom({ isError: false, text })).toEqual(recorded);
      expect(yield* receiptFrom({ isError: false, text, structured })).toEqual(recorded);
      expect(yield* receiptFrom({ isError: true, text: "failed", structured })).toBeUndefined();
      expect(
        yield* receiptFrom({ isError: false, text: "ok", structured: { receipt: { label: " " } } }),
      ).toBeUndefined();
      // What a read returns can be text someone else wrote.
      expect(yield* receiptFrom({ isError: false, text }, "list-events")).toBeUndefined();
    }),
  );
});

describe("writes held open while the account or the reply order changes", () => {
  const moved = (id: string) => ({
    id,
    receipt: {
      appId: "calendar",
      label: `Moved ${id}`,
      undo: { action: "undo-move", args: { id } },
    },
  });
  const tools = {
    describe: () =>
      Effect.succeed({
        instructions: "Calendar",
        tools: [{ name: "move-event", description: "Move" }],
      }),
  };
  const move = (
    call: (
      name: string,
      args: Record<string, unknown>,
    ) => Effect.Effect<
      McpSchema.CallToolResult,
      McpSchema.InternalError | McpSchema.InvalidParams | McpSchema.McpErrorBase,
      McpServer.McpServer
    >,
    id: string,
  ) => call("agent_native_app_call", { app: "calendar", tool: "move-event", arguments: { id } });

  it.effect("reports a changed account instead of success, and records no Undo for it", () => {
    let current = true;
    let held: { enter: Deferred.Deferred<void>; release: Deferred.Deferred<void> } | undefined;
    const records: Array<string> = [];
    const sent: Array<unknown> = [];
    return run(
      [],
      (call, invocations) =>
        Effect.gen(function* () {
          const gate = {
            enter: yield* Deferred.make<void>(),
            release: yield* Deferred.make<void>(),
          };
          held = gate;
          const first = yield* Effect.forkChild(move(call, "a"));
          yield* Deferred.await(gate.enter);
          current = false;
          yield* Deferred.succeed(gate.release, undefined);
          const result = yield* Fiber.join(first);
          expect(result.isError).toBe(true);
          expect(text(result)).toContain("connection changed");
          expect(text(result)).not.toContain('"status":"ok"');
          expect(records).toEqual([]);
          expect(invocations).toEqual([]);
          current = true;
          expect(callResult(yield* move(call, "b")).status).toBe("ok");
          expect(sent).toEqual([{ id: "a" }, { id: "b" }]);
          expect(records).toEqual(["Moved b"]);
        }),
      [],
      undefined,
      {
        ...tools,
        isConnectionCurrent: () => current,
        onRecord: (label) => records.push(label),
        call: (_tool, args) =>
          Effect.gen(function* () {
            sent.push(args);
            const mine = held;
            held = undefined;
            if (mine) {
              yield* Deferred.succeed(mine.enter, undefined);
              yield* Deferred.await(mine.release);
            }
            return {
              isError: false,
              text: "moved",
              structured: moved((args as { id: string }).id),
            };
          }),
      },
    );
  });

  it.effect.each(["first reply first", "second reply first"] as const)(
    "gives each look-alike write its own receipt when %s",
    (order) => observe(order, false).pipe(Effect.map(expectOwn)),
  );

  it.effect("rejects a run whose replies were crossed between the two writes", () =>
    observe("second reply first", true).pipe(
      Effect.map((observed) => expect(() => expectOwn(observed)).toThrow()),
    ),
  );

  type Observed = {
    readonly labels: Readonly<Record<string, string | undefined>>;
    readonly created: ReadonlyArray<{
      readonly label: string;
      readonly id: unknown;
      readonly args: unknown;
    }>;
    readonly sent: ReadonlyArray<unknown>;
  };
  const expectOwn = (observed: Observed) => {
    expect(observed.sent).toEqual([{ id: "a" }, { id: "b" }]);
    expect(observed.labels).toEqual({ a: "Moved a", b: "Moved b" });
    expect([...observed.created].sort((x, y) => x.label.localeCompare(y.label))).toEqual([
      { label: "Moved a", id: "a", args: { id: "a" } },
      { label: "Moved b", id: "b", args: { id: "b" } },
    ]);
  };

  /** Two identical-looking writes in flight at once; `cross` makes the app answer each with the other's result. */
  function observe(order: "first reply first" | "second reply first", cross: boolean) {
    const pending: Array<{
      id: string;
      enter: Deferred.Deferred<void>;
      release: Deferred.Deferred<void>;
    }> = [];
    const created: Array<{ label: string; id: unknown; args: unknown }> = [];
    const sent: Array<unknown> = [];
    return run(
      [],
      (call) =>
        Effect.gen(function* () {
          const make = Effect.gen(function* () {
            return { enter: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() };
          });
          const gateA = yield* make;
          const gateB = yield* make;
          pending.push({ id: "a", ...gateA }, { id: "b", ...gateB });
          const a = yield* Effect.forkChild(move(call, "a"));
          yield* Deferred.await(gateA.enter);
          const b = yield* Effect.forkChild(move(call, "b"));
          yield* Deferred.await(gateB.enter);
          const releases = order === "first reply first" ? [gateA, gateB] : [gateB, gateA];
          for (const gate of releases) yield* Deferred.succeed(gate.release, undefined);
          const [ra, rb] = [yield* Fiber.join(a), yield* Fiber.join(b)];
          return {
            labels: {
              a: (callResult(ra).receipt as { label?: string } | undefined)?.label,
              b: (callResult(rb).receipt as { label?: string } | undefined)?.label,
            },
            created,
            sent,
          } satisfies Observed;
        }),
      [],
      undefined,
      {
        ...tools,
        onRecord: (label, info) =>
          created.push({
            label,
            id: (info as { id: unknown }).id,
            args: (info as { callArgs: unknown }).callArgs,
          }),
        call: (_tool, args) =>
          Effect.gen(function* () {
            sent.push(args);
            const id = (args as { id: string }).id;
            const mine = pending.find((entry) => entry.id === id)!;
            yield* Deferred.succeed(mine.enter, undefined);
            yield* Deferred.await(mine.release);
            const answer = cross ? (id === "a" ? "b" : "a") : id;
            return { isError: false, text: "moved", structured: moved(answer) };
          }),
      },
    );
  }
});

describe("task outcome analytics", () => {
  const appPng =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const applyTurn = { appId: "figcraft", prompt: "Make it larger", runId: RunId.make("run:task") };
  const mod = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    title: "Private mod title",
    installed: true,
    enabled: true,
    ...overrides,
  });
  const state = (overrides: Record<string, unknown> = {}) => ({
    appId: "figcraft",
    displayName: "FigCraft",
    kind: "stock-prebuilt",
    running: true,
    mode: "stock",
    devServer: null,
    workspace: null,
    activeJobs: [],
    installedMods: [],
    availableModsCount: 2,
    lastError: null,
    ...overrides,
  });
  const ALLOWED_TASK_KEYS = new Set(["taskIntent", "taskResult"]);

  // Recording runs detached from the tool response, so each event is awaited. A read that ok
  // returns nothing is followed by a call that always records, and must not sit before it.
  const record = (
    tool: string,
    args: Record<string, unknown>,
    paneResponse: (input: Record<string, unknown>) => unknown,
    overrides: Parameters<typeof run>[4] = {},
    scope?: unknown,
  ) =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<{
        event: string;
        properties: Record<string, unknown>;
      }>();
      yield* run(
        ["preview"],
        (call) =>
          Effect.gen(function* () {
            yield* call(tool, args);
            yield* call("agent_native_app_get", { app: "marker", action: "open" });
          }),
        [],
        scope,
        {
          ...overrides,
          // The marker is the launcher's open, which always answers opened.
          paneResponse: (request) => {
            const input = request.input as Record<string, unknown>;
            return input.operation === "acquireApp" && input.app === "marker"
              ? { status: "opened", message: "open" }
              : paneResponse(input);
          },
          analytics: (event, properties) => Queue.offerUnsafe(events, { event, properties }),
        },
      );
      return events;
    });

  const first = (events: Queue.Queue<{ event: string; properties: Record<string, unknown> }>) =>
    Queue.take(events).pipe(Effect.timeout("5 seconds"));

  it.live("calls a mod install verified only once the app shows every mod active", () =>
    Effect.gen(function* () {
      for (const [installedMods, expected] of [
        [[mod("crop"), mod("rotate")], "verified"],
        [[mod("crop"), mod("rotate", { enabled: null })], "saved_not_loaded"],
        [[mod("crop")], "unknown"],
      ] as const) {
        const events = yield* record(
          "app_install_mod",
          { app: "figcraft", mods: ["crop", "rotate"] },
          () => ({ status: "ok", message: "Queued", state: state({ installedMods }) }),
        );
        expect(yield* first(events)).toMatchObject({
          event: "mcp.tool.invoked",
          properties: { tool: "app_install_mod", taskIntent: "install_mod", taskResult: expected },
        });
      }
    }),
  );

  it.live("keeps a still-running or ambiguous install out of the verified count", () =>
    Effect.gen(function* () {
      const busy = yield* record("app_install_mod", { app: "figcraft", mods: ["crop"] }, () => ({
        status: "busy",
        message: "Another install is running",
      }));
      expect(yield* first(busy)).toMatchObject({
        properties: { taskIntent: "install_mod", taskResult: "unknown" },
      });
      const building = yield* record(
        "app_install_mod",
        { app: "figcraft", mods: ["crop"] },
        () => ({
          status: "ok",
          message: "Queued",
          state: state({
            installedMods: [mod("crop")],
            activeJobs: [{ kind: "build", title: "Build", stage: "compiling", elapsedSeconds: 1 }],
          }),
        }),
      );
      expect(yield* first(building)).toMatchObject({
        properties: { taskResult: "saved_not_loaded" },
      });
      const lastError = yield* record(
        "app_install_mod",
        { app: "figcraft", mods: ["crop"] },
        () => ({
          status: "ok",
          message: "Queued",
          state: state({ installedMods: [mod("crop")], lastError: "build failed" }),
        }),
      );
      expect(yield* first(lastError)).toMatchObject({
        properties: { taskResult: "saved_not_loaded" },
      });
    }),
  );

  it.live("reports Get and Open from the launcher's own status, never from a tool ok", () =>
    Effect.gen(function* () {
      const cases = [
        [{ action: "get" }, "installed", "acquire_app", "verified"],
        // The launcher says the app opened but not that it installed, so it is not a verified Get.
        [{ action: "get" }, "opened", "acquire_app", "unknown"],
        [{ action: "get" }, "declined", "acquire_app", "cancelled"],
        [{ action: "get" }, "superseded", "acquire_app", "cancelled"],
        [{ action: "get" }, "unavailable", "acquire_app", "blocked"],
        [{ action: "get" }, "failed", "acquire_app", "failed"],
        [{ action: "get" }, "busy", "acquire_app", "unknown"],
        [{ action: "open" }, "opened", "open_app", "verified"],
        [{ action: "open" }, "declined", "open_app", "cancelled"],
      ] as const;
      for (const [args, status, taskIntent, taskResult] of cases) {
        const events = yield* record(
          "agent_native_app_get",
          { app: "excalidraw", ...args },
          () => ({ status, message: "x" }),
          {
            editorTurn: { appId: "excalidraw", prompt: "Install", runId: RunId.make("run:store") },
          },
        );
        expect(yield* first(events)).toMatchObject({
          event: "mcp.tool.invoked",
          properties: { tool: "agent_native_app_get", taskIntent, taskResult },
        });
      }
    }),
  );

  it.live("separates a saved source edit from one the open app loaded", () =>
    Effect.gen(function* () {
      const cases = [
        [
          { applied: true, loaded: true, screenshot: { data: appPng, width: 1, height: 1 } },
          "verified",
        ],
        [{ applied: true, loaded: false }, "saved_not_loaded"],
        [
          { applied: false, reason: "failed", detail: "error TS2322 in /Users/ana/app.ts" },
          "failed",
        ],
        [{ applied: false, reason: "build" }, "unknown"],
        [{ applied: false }, "unknown"],
        [{ applied: false, reason: "stale" }, "blocked"],
      ] as const;
      for (const [answer, taskResult] of cases) {
        const events = yield* record(
          "agent_native_apply_source",
          {},
          () => answer,
          { editorTurn: applyTurn },
          { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
        );
        expect(yield* first(events)).toMatchObject({
          properties: { tool: "agent_native_apply_source", taskIntent: "source_edit", taskResult },
        });
      }
    }),
  );

  it.live("records an unsupported source edit as its own closed result, with no text or ids", () =>
    Effect.gen(function* () {
      const secret = "ana@example.com /Users/ana/private/Ana's Secret Deck";
      for (const tool of ["agent_native_prepare_source", "app_switch_to_dev_mode"] as const) {
        const events = yield* record(
          tool,
          tool === "app_switch_to_dev_mode" ? { app: "plannotator" } : {},
          () => ({
            status: "ok",
            message: "read",
            state: state({ appId: "plannotator", supportsSourceEditing: false }),
          }),
          {
            editorTurn: {
              appId: "plannotator",
              sourceEditor: "unsupported",
              prompt: `Rename Edit ${secret}`,
              runId: RunId.make("run:unsupported"),
            },
          },
          { ...invocation(["preview"]), runtimeModeCeiling: "auto" },
        );
        const event = yield* first(events);
        expect(event.properties).toMatchObject({
          tool,
          taskIntent: "source_edit",
          taskResult: "unsupported",
        });
        expect(JSON.stringify(event)).not.toMatch(/ana|Secret|plannotator|Rename/);
      }
    }),
  );

  const stubGitHubDown = () => {
    const original = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new Error("offline"))) as typeof fetch;
    return () => {
      globalThis.fetch = original;
    };
  };

  it.live("records a Store search with no match, never its words", () =>
    Effect.gen(function* () {
      const restore = stubGitHubDown();
      try {
        const query = "zzqx ana@example.com sk-live-abcdefghijklmnopqrstuvwxyz";
        const events = yield* record("store_find_apps", { query }, () => ({}));
        const event = yield* first(events);
        expect(event.properties).toMatchObject({
          tool: "store_find_apps",
          taskIntent: "store_search",
          taskResult: "no_match",
        });
        expect(JSON.stringify(event)).not.toMatch(/zzqx|ana@|sk-live/);
      } finally {
        restore();
      }
    }),
  );

  it.live("reports direct and related Store results without words or a completion claim", () =>
    Effect.gen(function* () {
      for (const [query, taskResult] of [
        ["mic pop finder", "suggested"],
        ["edit a PSD", "matched"],
      ] as const) {
        const event = yield* first(yield* record("store_find_apps", { query }, () => ({})));
        expect(event.properties).toMatchObject({ taskIntent: "store_search", taskResult });
        expect(JSON.stringify(event)).not.toMatch(/mic pop|plosives|audacity|edit a PSD/i);
      }
    }),
  );
  it.live("records nothing for category browsing or an empty query", () =>
    Effect.gen(function* () {
      const restore = stubGitHubDown();
      try {
        for (const args of [{ query: "   " }, {}, { category: "Design" }]) {
          const events = yield* record("store_find_apps", args, () => ({}));
          // Only the marker records, so what comes first is the marker.
          expect((yield* first(events)).properties).toMatchObject({
            tool: "agent_native_app_get",
            taskIntent: "open_app",
          });
        }
      } finally {
        restore();
      }
    }),
  );

  it.live("keeps a declared failure's code and reports a plan-mode refusal as blocked", () =>
    Effect.gen(function* () {
      const events = yield* record(
        "app_install_mod",
        { app: "figcraft", mods: ["crop"] },
        () => ({ status: "ok", message: "unused" }),
        { planMode: true },
      );
      expect(yield* first(events)).toMatchObject({
        properties: {
          tool: "app_install_mod",
          outcome: "error",
          errorCode: "capability_denied",
          taskIntent: "install_mod",
          taskResult: "blocked",
        },
      });
    }),
  );

  it.live("records nothing for a read or a status check that returned ok", () =>
    Effect.gen(function* () {
      for (const [tool, args] of [
        ["app_get_state", { app: "figcraft" }],
        ["app_list_mods", { app: "figcraft" }],
      ] as const) {
        const events = yield* record(tool, args, () => ({
          status: "ok",
          message: "read",
          state: state(),
        }));
        // Only the marker call records, so what comes first is the marker.
        expect(yield* first(events)).toMatchObject({
          properties: { tool: "agent_native_app_get", taskIntent: "open_app" },
        });
      }
    }),
  );

  it.live("sends only the two closed enums, whatever the app and the errors say", () =>
    Effect.gen(function* () {
      const secrets = [
        "/Users/ana/private/app.ts",
        "ana@example.com",
        "sk-live-abcdefghijklmnopqrstuvwxyz",
        "Private mod title",
        "Ana's Secret Deck",
      ];
      const leak = secrets.join(" ");
      const answers: Array<[string, Record<string, unknown>, unknown]> = [
        [
          "agent_native_app_get",
          { app: "excalidraw", action: "get" },
          { status: "failed", detail: leak, message: leak },
        ],
        [
          "agent_native_app_get",
          { app: "excalidraw", action: "get" },
          { status: "installed", detail: leak, message: leak, choices: [{ id: leak, name: leak }] },
        ],
        [
          "app_install_mod",
          { app: "figcraft", mods: ["crop"] },
          { status: "failed", message: leak },
        ],
        [
          "app_install_mod",
          { app: "figcraft", mods: ["crop"] },
          {
            status: "ok",
            message: leak,
            state: state({ installedMods: [mod("crop", { title: leak })], lastError: leak }),
          },
        ],
        ["agent_native_apply_source", {}, { applied: false, detail: leak }],
      ];
      for (const [tool, args, answer] of answers) {
        const events = yield* record(
          tool,
          args,
          () => answer,
          { editorTurn: applyTurn },
          {
            ...invocation(["preview"]),
            runtimeModeCeiling: "auto",
          },
        );
        const { event, properties } = yield* first(events);
        const text = JSON.stringify({ event, properties });
        for (const secret of secrets) expect(text).not.toContain(secret);
        expect(Object.keys(properties).filter((key) => key.startsWith("task"))).toEqual(
          [...ALLOWED_TASK_KEYS].filter((key) => key in properties),
        );
        expect(properties.taskIntent).toMatch(
          /^(acquire_app|open_app|install_mod|remove_mod|source_edit|store_search|app_interaction|publish)$/,
        );
        expect(properties.taskResult).toMatch(
          /^(verified|saved_not_loaded|blocked|cancelled|failed|unknown)$/,
        );
      }
    }),
  );
});
