import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as AppActionApprovalState from "./AppActionApprovalState.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ActionReceipts from "./ActionReceipts.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as AgentNativeApps from "./AgentNativeApps.ts";
import * as ServerConfig from "../config.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { layer as handlersLayer } from "../mcp/toolkits/agentNativeApps/handlers.ts";
import { AgentNativeAppsToolkit } from "../mcp/toolkits/agentNativeApps/tools.ts";
import { describe, expect, it } from "@effect/vitest";
import { isTurnGrantTool } from "@t3tools/contracts/agentNativeApps";
import {
  EnvironmentId,
  EventId,
  ProviderSessionId,
  RunId,
  NodeId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2Run,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderSession,
  OrchestrationV2TurnItem,
  OrchestrationV2ProviderThread,
  type OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Broker from "../mcp/PreviewAutomationBroker.ts";
import { capProviderItemForStorage } from "../orchestration-v2/appCallStorage.ts";
import * as Store from "../orchestration-v2/ProjectionStore.ts";
import * as Events from "../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as TurnGrants from "./TurnGrants.ts";
import { callAppTool, type AgentNativeAppTool } from "./AgentNativeAppClient.ts";
import { loadMcpBridge } from "../../../../packages/provider-pi/src/server/mcpBridge.testkit.ts";
import { ClaudeProviderCapabilities } from "../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";

const app = {
  app: "calendar",
  name: "Calendar",
  profileId: "calendar",
  url: "https://apps.example/calendar-2",
  mcpUrl: "https://apps.example/calendar-2/mcp",
};
const invocation: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "session",
  thread: {
    threadId: ThreadId.make("thread"),
    providerSessionId: "session",
    originatingRunId: RunId.make("turn-1"),
    providerInstanceId: ProviderInstanceId.make("provider"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["preview"]),
};
const forRun = (id: string): McpInvocationScope => ({
  ...invocation,
  thread: { ...invocation.thread!, originatingRunId: RunId.make(id) },
});
const unbound: McpInvocationScope = {
  ...invocation,
  requestNamespace: "credential",
  thread: { ...invocation.thread!, providerSessionId: "credential", originatingRunId: undefined },
};
type GrantDriver = "codex" | "claudeAgent" | "pi";
const callFor =
  (driver: GrantDriver) =>
  (callId = "call-1", args: unknown = { tool: "list-events", arguments: { a: 1, b: 2 } }) => ({
    metadata:
      driver === "codex"
        ? { callId, threadId: "native-thread" }
        : { [driver === "pi" ? "agent-native/piToolCallId" : "claudecode/toolUseId"]: callId },
    arguments: args,
    decodeArguments: Option.some,
  });
const sentHeader = (grant?: TurnGrants.TurnGrant, tool = "list-events") =>
  Effect.gen(function* () {
    const isValid = grant === undefined ? undefined : yield* grant.isValid;
    return yield* Effect.promise(async () => {
      let header: string | null = null;
      await callAppTool(
        { mcpUrl: app.mcpUrl, headers: {} },
        tool,
        {},
        async (_url, init) => {
          header = new Headers(init?.headers).get("x-agent-native-turn-grant");
          return Response.json({ result: { content: [] } });
        },
        undefined,
        grant?.id,
        isValid === undefined ? undefined : async () => isValid,
      );
      return header;
    });
  });
const decodeTurnItem = Schema.decodeSync(OrchestrationV2TurnItem);
const itemFor =
  (driver: GrantDriver) =>
  (callId = "call-1", runId = "turn-1", args = callFor(driver)().arguments) =>
    decodeTurnItem({
      id: `item-${callId}`,
      threadId: "thread",
      runId,
      nodeId: null,
      providerThreadId: "provider-thread",
      providerTurnId: null,
      nativeItemRef: { driver, nativeId: callId, strength: "strong" },
      parentItemId: null,
      ordinal: 1,
      title: null,
      startedAt: DateTime.makeUnsafe(0),
      completedAt: null,
      updatedAt: DateTime.makeUnsafe(0),
      type: "dynamic_tool",
      toolName:
        driver === "codex"
          ? "t3-code.agent_native_app_call"
          : "mcp__t3-code__agent_native_app_call",
      input: args,
      status: "running",
    });
const decodeRun = Schema.decodeUnknownSync(OrchestrationV2Run);
const run = (id: string, status = "running") =>
  decodeRun({
    id,
    threadId: "thread",
    ordinal: 1,
    providerInstanceId: "provider",
    modelSelection: { instanceId: "provider", model: "test" },
    providerThreadId: null,
    userMessageId: `message-${id}`,
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: DateTime.makeUnsafe(0),
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  });
const decodeMessage = Schema.decodeSync(OrchestrationV2ConversationMessage);
const message = (runId = "turn-1") =>
  decodeMessage({
    id: `message-${runId}`,
    threadId: "thread",
    runId,
    nodeId: null,
    role: "user",
    createdBy: "user",
    creationSource: "web",
    text: "Check my calendar",
    attachments: [],
    streaming: false,
    createdAt: DateTime.makeUnsafe(0),
    updatedAt: DateTime.makeUnsafe(0),
  });
const decodeSession = Schema.decodeSync(OrchestrationV2ProviderSession);
const sessionFor = (driver: GrantDriver) =>
  decodeSession({
    id: "session",
    driver,
    providerInstanceId: "provider",
    status: "running",
    cwd: "/workspace",
    model: "test",
    capabilities: driver === "codex" ? CodexProviderCapabilities : ClaudeProviderCapabilities,
    createdAt: DateTime.makeUnsafe(0),
    updatedAt: DateTime.makeUnsafe(0),
    lastError: null,
  });
const decodeProviderThread = Schema.decodeEffect(OrchestrationV2ProviderThread);
const fixtureFor = (driver: GrantDriver, threadId = invocation.thread!.threadId) =>
  Effect.gen(function* () {
    let runs = [run("turn-1")];
    let messages = [message()];
    let providerSessions = [sessionFor(driver)];
    let shellOverrides: Partial<ReturnType<typeof liveThreadShell>> = {};
    let items: Array<OrchestrationV2TurnItem> = [];
    let providerThreads = [
      yield* decodeProviderThread({
        id: "provider-thread",
        driver,
        providerInstanceId: "provider",
        nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
        providerSessionId: "session",
        appThreadId: threadId,
        ownerNodeId: null,
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: DateTime.makeUnsafe(0),
        updatedAt: DateTime.makeUnsafe(0),
      }),
    ];
    let credentialId = "credential";
    let stalled = false;
    const reading = yield* Queue.unbounded<void>();
    let mints = 0;
    let mint: Effect.Effect<unknown> = Effect.succeed({ grantId: "grant-1" });
    const started = yield* Queue.unbounded<number>();
    const lifecycle = yield* Queue.unbounded<{
      stored: OrchestrationV2StoredEvent;
      processed: Deferred.Deferred<void>;
    }>();
    const observing = yield* Deferred.make<void>();
    const itemLifecycle = yield* Queue.unbounded<{
      stored: OrchestrationV2StoredEvent;
      processed: Deferred.Deferred<void>;
    }>();
    const context = yield* Layer.build(
      TurnGrants.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(McpProviderSessions)({
              read: () =>
                Effect.sync(() => ({
                  environmentId: invocation.environmentId,
                  threadId,
                  providerInstanceId: invocation.thread!.providerInstanceId,
                  providerSessionId: credentialId,
                  endpoint: "http://localhost/mcp",
                  authorizationHeader: "Bearer test",
                  browserToolsAvailable: true,
                })),
            }),
            Layer.mock(Store.ProjectionStoreV2)({
              getThreadShell: () =>
                Effect.suspend(() =>
                  stalled
                    ? Queue.offer(reading, undefined).pipe(Effect.andThen(Effect.never))
                    : Effect.sync(() => {
                        const active = runs.filter((run) =>
                          ["running", "waiting", "starting"].includes(run.status),
                        );
                        return {
                          ...liveThreadShell(threadId, {
                            activeRunId: active.length === 1 ? active[0]!.id : null,
                          }),
                          ...shellOverrides,
                        };
                      }),
                ),
              getThreadRecords: (() =>
                Effect.sync(() => ({
                  runs,
                  messages,
                  providerSessions,
                  turnItems: items,
                  providerThreads,
                }))) as Store.ProjectionStoreV2["Service"]["getThreadRecords"],
            }),
            Layer.mock(Broker.PreviewAutomationBroker)({
              invoke: (() =>
                Effect.gen(function* () {
                  yield* Queue.offer(started, ++mints);
                  return yield* mint;
                })) as Broker.PreviewAutomationBroker["Service"]["invoke"],
            }),
            Layer.mock(Events.EventSinkV2)({
              latestSequence: () => Effect.succeed(0),
              stream: (input) =>
                Stream.fromQueue(
                  input?.eventType === "turn-item.updated" ? itemLifecycle : lifecycle,
                ).pipe(
                  Stream.onStart(
                    input?.eventType === "turn-item.updated"
                      ? Deferred.succeed(observing, undefined)
                      : Effect.void,
                  ),
                  Stream.flatMap(({ stored, processed }) =>
                    Stream.concat(
                      Stream.succeed(stored),
                      Stream.fromEffect(Deferred.succeed(processed, undefined)).pipe(Stream.drain),
                    ),
                  ),
                ),
            }),
          ),
        ),
      ),
    );
    const prepare = (
      scope = invocation,
      entry = app,
      toolCall?: TurnGrants.HostedAppInvocation,
      listing?: ReadonlyArray<AgentNativeAppTool>,
    ) =>
      TurnGrants.TurnGrants.pipe(
        Effect.flatMap((service) =>
          service.prepare(
            scope,
            entry,
            toolCall === undefined ? "list-events" : (toolCall.arguments as { tool?: string }).tool,
            toolCall,
            listing,
          ),
        ),
        Effect.provide(context),
      );
    const get = (scope = invocation, entry = app, toolCall?: TurnGrants.HostedAppInvocation) =>
      prepare(scope, entry, toolCall).pipe(
        Effect.flatMap(
          (prepared) => prepared?.pipe(Effect.map((grant) => grant?.id)) ?? Effect.void,
        ),
      );
    return {
      prepare,
      get,
      context,
      reading,
      stall: () => {
        stalled = true;
      },
      setCredential: (id: string) => {
        credentialId = id;
      },
      started,
      lifecycle,
      itemLifecycle,
      observing,
      setProviderThread: (value: Partial<OrchestrationV2ProviderThread>) => {
        providerThreads = providerThreads.map((thread) => ({ ...thread, ...value }));
      },
      setItems: (value: typeof items) => {
        items = value;
      },
      get mints() {
        return mints;
      },
      setRuns: (value: typeof runs) => {
        runs = value;
        messages = value.map((run) => message(run.id));
      },
      setMessages: (value: typeof messages) => {
        messages = value;
      },
      setSessions: (value: typeof providerSessions) => {
        providerSessions = value;
      },
      setShell: (value: typeof shellOverrides) => {
        shellOverrides = value;
      },
      setMint: (value: typeof mint) => {
        mint = value;
      },
    };
  });

/** Runs the real agent_native_app_call handler and reports the grant header the app was sent. */
const callThroughHandler = (
  f: Effect.Success<ReturnType<typeof fixtureFor>>,
  raw: Record<string, unknown>,
  metadata: Record<string, unknown> | undefined,
  entry: AgentNativeApps.AgentNativeAppEntry = app,
  listing?: ReadonlyArray<AgentNativeAppTool>,
) =>
  Effect.gen(function* () {
    const client = McpSchema.McpServerClient.of({
      clientId: 1,
      clientCapabilities: {},
      clientInfo: { name: "test", version: "1" },
      protocolVersion: "2025-06-18",
      initializePayload: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
      requestMetadata: metadata,
      getClient: Effect.die("unused"),
    });
    const headers: Array<string | null> = [];
    const result = yield* McpServer.McpServer.pipe(
      Effect.flatMap((server) =>
        server.callTool({ name: "agent_native_app_call", arguments: raw }),
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, unbound),
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provide(
        McpHttpServer.toolkitRegistration(AgentNativeAppsToolkit, handlersLayer).pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/projects" })),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (threadId) =>
                Effect.succeed({
                  ...liveThreadShell(threadId),
                  providerInstanceId: unbound.thread!.providerInstanceId,
                }),
            }),
          ),
          Layer.provide(Layer.mock(ActionReceipts.ActionReceipts)({})),
          Layer.provide(Layer.succeedContext(f.context)),
          Layer.provide(
            Layer.mock(AgentNativeApps.AgentNativeApps)({
              credentialEpoch: () => Effect.succeed(0),
              isConnectionCurrent: () => Effect.succeed(true),
              list: () => [entry],
              find: () => entry,
              findPane: () => entry,
              connect: () =>
                Effect.succeed({
                  status: "connected" as const,
                  connection: { mcpUrl: entry.mcpUrl, headers: {} },
                }),
              markRead: () => true,
              trackHeld: () => false,
              lastTools: () => listing,
              manifest: () => Effect.undefined,
              describe: () =>
                Effect.succeed({
                  instructions: "",
                  tools: listing ?? [{ name: "list-events", annotations: { readOnlyHint: true } }],
                }),
              call: (_app, connection, tool, args, caller) =>
                Effect.gen(function* () {
                  const grant =
                    caller.turnGrant === undefined ? undefined : yield* caller.turnGrant;
                  const valid = grant === undefined ? false : yield* grant.isValid;
                  return yield* Effect.promise(() =>
                    callAppTool(
                      connection,
                      tool,
                      args,
                      async (_url, init) => {
                        headers.push(new Headers(init?.headers).get("x-agent-native-turn-grant"));
                        return Response.json({ result: { content: [] } });
                      },
                      undefined,
                      grant?.id,
                      grant === undefined ? undefined : async () => valid,
                    ),
                  );
                }),
            }),
          ),
          // A read brings its app forward; this one has no pane to show it in.
          Layer.provide(
            Layer.mock(Broker.PreviewAutomationBroker)({
              invoke: () =>
                Effect.succeed({
                  app: "calendar",
                  status: "error",
                  code: "pane_not_available",
                  message: "No pane here.",
                } as never),
            }),
          ),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "turn-grant-codec-" })),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );
    return { result, headers };
  });

it.effect.each([
  "read",
  "wrong tool",
  "prefix",
  "wrapped",
  "extra arguments",
  "wrong turn",
  "edit",
])("requires an exact isolated pin read (%s)", (state) =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("assistant-discussion-canvas-read-pin");
    const f = yield* fixtureFor("codex", threadId);
    const scope = { ...unbound, thread: { ...unbound.thread!, threadId } };
    const posted = decodeMessage({
      ...message(),
      threadId,
      id: "assistant-discussion-mention:" + threadId + ":post",
      createdBy: "system",
      creationSource: "server",
    });
    f.setRuns([{ ...run("turn-1"), threadId, userMessageId: posted.id }]);
    f.setMessages([posted]);
    const read = "agent_native_read_elements";
    const tool = state === "edit" ? "agent_native_edit_selection" : read;
    const recorded = itemFor("codex")("call-1", state === "wrong turn" ? "turn-2" : "turn-1", {});
    if (recorded.type !== "dynamic_tool") throw new Error("Expected a tool call");
    f.setItems([
      {
        ...recorded,
        threadId,
        toolName:
          state === "prefix"
            ? "t3-code." + read
            : state === "wrong tool"
              ? "other"
              : state === "wrapped"
                ? "tool_call"
                : tool,
        input:
          state === "wrapped"
            ? { name: read, arguments: {} }
            : state === "extra arguments"
              ? { path: "other" }
              : {},
      },
    ]);
    const grants = yield* TurnGrants.TurnGrants.pipe(Effect.provide(f.context));
    const verify = () =>
      grants.canvasRun(
        scope,
        { ...callFor("codex")("call-1", {}), decodeArguments: () => Option.some({}) },
        tool,
      );
    expect(yield* verify()).toBe(state === "read" ? "turn-1" : undefined);
    expect(yield* verify()).toBeUndefined();
  }).pipe(Effect.scoped),
);

describe.each(["codex", "claudeAgent", "pi"] as const)("per-turn app grants (%s)", (driver) => {
  const call = callFor(driver);
  const item = itemFor(driver);
  const session = sessionFor(driver);
  const fixture = fixtureFor(driver);

  it.effect.each([
    "live",
    "wrapped",
    "wrapped wrong tool",
    "different provider",
    "detached session",
    "cancelled",
    "later turn",
    "ordinary message",
    "wrong tool",
  ])("binds a canvas call to its originating mention (%s)", (state) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const id = message().id;
      const posted = decodeMessage({
        ...message(),
        id: state === "ordinary message" ? id : "assistant-discussion-mention:thread:post",
        createdBy: "system",
        creationSource: "server",
      });
      f.setRuns([
        {
          ...run("turn-1", state === "cancelled" ? "cancelled" : "running"),
          userMessageId: posted.id,
        },
      ]);
      f.setMessages([posted]);
      if (state === "later turn") f.setRuns([run("turn-2")]);
      if (state === "different provider")
        f.setProviderThread({ providerInstanceId: ProviderInstanceId.make("other") });
      if (state === "detached session") f.setSessions([]);
      const read = "agent_native_read_elements";
      const recorded = item("call-1", "turn-1", {});
      if (recorded.type !== "dynamic_tool") throw new Error("Expected a tool call");
      const wrapped = state.startsWith("wrapped");
      f.setItems([
        {
          ...recorded,
          ...(wrapped && {
            input: {
              name: state === "wrapped" ? read : "agent_native_edit_selection",
              arguments: {},
            },
          }),
          toolName:
            state === "wrong tool"
              ? recorded.toolName
              : (driver === "codex" ? "t3-code." : "mcp__t3-code__") +
                (wrapped ? "tool_call" : read),
        },
      ]);
      const grants = yield* TurnGrants.TurnGrants.pipe(Effect.provide(f.context));
      const verify = () => grants.canvasRun(unbound, call("call-1", {}), read);
      if (state === "different provider") {
        const pending = yield* verify().pipe(Effect.forkChild);
        yield* Deferred.await(f.observing);
        yield* TestClock.adjust("500 millis");
        expect(yield* Fiber.join(pending)).toBeUndefined();
        expect(f.mints).toBe(0);
        return;
      }
      const bound = driver !== "pi" && (state === "live" || state === "wrapped");
      expect(yield* verify()).toBe(bound ? "turn-1" : undefined);
      expect(yield* verify()).toBeUndefined();
      expect(f.mints).toBe(0);
    }).pipe(Effect.scoped),
  );
  it("decides tool grants from the app's metadata, with the legacy list only when it has none", () => {
    const mark = (name: string, kind?: unknown) => ({
      name,
      ...(kind === undefined ? {} : { _meta: { "agent-native/userTurn": kind } }),
    });
    const listing = [
      mark("read-mail-thread", "read"),
      mark("send-gmail-message", "approval"),
      mark("list-mail-for-chat", "write"),
      mark("manage-gmail-draft"),
      mark("new-mail-read", "read"),
      mark("create-mail-label", "direct"),
    ];
    expect(isTurnGrantTool("mail", "read-mail-thread", listing)).toBe(true);
    expect(isTurnGrantTool("mail", "send-gmail-message", listing)).toBe(true);
    expect(isTurnGrantTool("mail", "new-mail-read", listing)).toBe(true);
    // A direct write uses the grant and its own needsApproval predicate decides each call.
    expect(isTurnGrantTool("mail", "create-mail-label", listing)).toBe(true);
    // Marked listings decide for every tool: unmarked, unknown-valued and absent tools get nothing.
    expect(isTurnGrantTool("mail", "manage-gmail-draft", listing)).toBe(false);
    expect(isTurnGrantTool("mail", "list-mail-for-chat", listing)).toBe(false);
    expect(isTurnGrantTool("mail", "not-listed", listing)).toBe(false);
    expect(isTurnGrantTool("slides", "read-mail-thread", listing)).toBe(false);
    // No listing, or one without any marks, keeps the old behavior for a release.
    for (const unmarked of [undefined, [mark("manage-gmail-draft")]])
      expect(isTurnGrantTool("mail", "manage-gmail-draft", unmarked)).toBe(true);
    expect(isTurnGrantTool("mail", "list-mail-for-chat", undefined)).toBe(true);
    expect(isTurnGrantTool("mail", "list-inbox-threads", undefined)).toBe(false);
  });
  it.effect.each(
    (
      [
        ["calendar", "list-events", "/calendar-2", true],
        ["calendar", "manage-event", "/calendar-2", true],
        ["calendar", "list-calendars", "/calendar-2", false],
        ["calendar", "list-events", "/calendar", false],
        ["calendar", "list-events", "/calendar-2/other", false],
        ["calendar", "list-events", "/not-calendar-2", false],
        ["calendar", "list-events", "invalid-url", false],
        ["tasks", "list-tasks", "/tasks-2", false],
        ["tasks", "list-events", "/calendar-2", false],
        ...[
          "list-events",
          "manage-event",
          "manage-gmail-thread",
          "manage-gmail-draft",
          "list-gmail-labels",
          "anything",
        ].map((tool) => ["mail", tool, "/calendar-2", false] as const),
        ["mail", "manage-gmail-draft", "/mail-2", true],
        ["mail", "manage-gmail-thread", "/mail-2", true],
        ["mail", "get-mail-split-config", "/mail-2", true],
        ["mail", "read-mail-thread", "/mail-2", true],
        ["mail", "update-mail-split-config", "/mail-2", true],
        ["mail", "list-gmail-labels", "/mail-2", false],
        ["mail", "manage-gmail-draft", "/mail", false],
        ["mail", "list-events", "/mail-2", false],
      ] satisfies ReadonlyArray<readonly [string, string, string, boolean]>
    ).map(([appId, tool, path, allowed]) => ({ appId, tool, path, allowed })),
  )("gates $appId $tool at $path before minting", ({ appId, tool, path, allowed }) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      if (tool === "manage-event") f.setMessages([{ ...message(), creationSource: "mobile" }]);
      const proof = call("call-1", { tool, arguments: {} });
      f.setItems([item("call-1", "turn-1", proof.arguments)]);
      const prepared = yield* f.prepare(
        unbound,
        { ...app, app: appId, url: path === "invalid-url" ? path : `https://apps.example${path}` },
        proof,
      );
      const grant = prepared === undefined ? undefined : yield* prepared;
      expect(grant?.id).toBe(allowed ? "grant-1" : undefined);
      expect(yield* sentHeader(grant, tool)).toBe(allowed ? "grant-1" : null);
      expect(f.mints).toBe(allowed ? 1 : 0);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["team-chat", "/slack-2", "send-drafts"],
    ["team-chat", "/slack-2", "reply-to-message"],
    ["content", "/content-2", "delete-content-comment"],
  ] as const)("requires exact tool metadata for %s at %s to mint for %s", ([appId, path, tool]) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const entry = { ...app, app: appId, url: `https://apps.example${path}` };
      const proof = call("call-1", { tool, arguments: { id: "draft-1" } });
      f.setItems([item("call-1", "turn-1", proof.arguments)]);
      const marked = { name: tool, _meta: { "agent-native/userTurn": "approval" } };
      const other = { ...marked, name: "other-action" };
      for (const listing of [undefined, [{ name: tool }], [other, { name: tool }]]) {
        expect(yield* f.prepare(unbound, entry, proof, listing)).toBeUndefined();
      }
      expect(
        yield* f.prepare(unbound, { ...entry, url: entry.url + "/elsewhere" }, proof, [marked]),
      ).toBeUndefined();
      expect(f.mints).toBe(0);
      const prepared = yield* f.prepare(unbound, entry, proof, [marked]);
      const grant = prepared === undefined ? undefined : yield* prepared;
      expect(yield* sentHeader(grant, tool)).toBe("grant-1");
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["list-events", "read", true],
    ["manage-event", undefined, false],
  ] as const)("mints for $0 only when its app metadata marks it", ([tool, kind, allowed]) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const proof = call("call-1", { tool, arguments: {} });
      f.setItems([item("call-1", "turn-1", proof.arguments)]);
      const listing = [
        { name: "list-events", _meta: { "agent-native/userTurn": "read" } },
        { name: "manage-event" },
      ] satisfies ReadonlyArray<AgentNativeAppTool>;
      const prepared = yield* f.prepare(unbound, app, proof, listing);
      expect(prepared === undefined ? undefined : (yield* prepared)?.id).toBe(
        kind !== undefined && allowed ? "grant-1" : undefined,
      );
      expect(f.mints).toBe(allowed ? 1 : 0);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    "automation",
    "schedule",
    "a2a",
    "subagent",
    "restart",
    "background",
    "missing message",
    "wrong thread",
    "wrong run",
    "wrong role",
    "provider",
    "mcp",
    "subagent caller",
    "subagent thread",
  ] as const)("refuses a proven call from %s work without minting", (kind) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setRuns([
        {
          ...run("turn-1"),
          ...(kind === "restart" ? { restartContinuationOfRunId: RunId.make("old") } : {}),
          ...(kind === "subagent" ? { delegatedTaskId: NodeId.make("task") } : {}),
        },
      ]);
      f.setMessages(
        kind === "missing message"
          ? []
          : [
              {
                ...message(),
                ...(kind === "automation"
                  ? { createdBy: "system" as const, creationSource: "server" as const }
                  : {}),
                ...(kind === "schedule"
                  ? { scheduledTaskId: ScheduledTaskId.make("schedule") }
                  : {}),
                ...(kind === "a2a" ? { senderThreadId: ThreadId.make("sender") } : {}),
                ...(kind === "background" ? { createdBy: "agent" as const } : {}),
                ...(kind === "wrong thread" ? { threadId: ThreadId.make("other") } : {}),
                ...(kind === "wrong run" ? { runId: RunId.make("other") } : {}),
                ...(kind === "wrong role" ? { role: "assistant" as const } : {}),
                ...(kind === "provider" || kind === "mcp" ? { creationSource: kind } : {}),
              },
            ],
      );
      if (kind === "subagent thread")
        f.setShell({
          lineage: {
            rootThreadId: ThreadId.make("parent"),
            parentThreadId: ThreadId.make("parent"),
            relationshipToParent: "subagent",
          },
        });
      f.setItems([item()]);
      const scope =
        kind === "subagent caller"
          ? { ...unbound, thread: { ...unbound.thread!, subagent: true } }
          : unbound;
      expect(yield* f.get(scope, app, call())).toBeUndefined();
      expect(f.mints).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    "completed",
    "waiting",
    "failed",
    "interrupted",
    "cancelled",
    "rolled_back",
    "superseded",
    "thread deleted",
    "session stopped",
    "session error",
    "session detached",
    "9 minutes",
  ] as const)("drops a captured grant before the next attempt after %s", (exit) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const prepared = yield* f.prepare();
      const grant = yield* prepared!;
      expect(yield* sentHeader(grant)).toBe("grant-1");
      if (exit === "thread deleted") f.setShell({ deletedAt: DateTime.makeUnsafe(0) });
      else if (exit === "session stopped" || exit === "session error")
        f.setSessions([{ ...session, status: exit === "session stopped" ? "stopped" : "error" }]);
      else if (exit === "session detached") f.setSessions([]);
      else if (exit === "9 minutes") yield* TestClock.adjust("9 minutes");
      else if (exit === "superseded") f.setRuns([run("turn-2")]);
      else f.setRuns([run("turn-1", exit)]);
      expect(yield* sentHeader(grant)).toBeNull();
      expect(yield* grant!.isValid).toBe(false);
      expect(yield* prepared!).toBeUndefined();
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect.each(["wrong tool", "completed", "subagent item", "duplicate", "missing metadata"])(
    "omits a grant for %s proof",
    (reason) =>
      Effect.gen(function* () {
        const f = yield* fixture;
        const recorded = item();
        f.setItems(
          reason === "duplicate"
            ? [recorded, { ...recorded, id: TurnItemId.make(recorded.id + "-duplicate") }]
            : [
                {
                  ...recorded,
                  ...(reason === "wrong tool" ? { toolName: "other.agent_native_app_call" } : {}),
                  ...(reason === "completed" ? { status: "completed" as const } : {}),
                  ...(reason === "subagent item" ? { runId: null } : {}),
                },
              ],
        );
        expect(
          yield* f.get(
            unbound,
            app,
            reason === "missing metadata"
              ? { ...call(), metadata: { callId: "", threadId: "" } }
              : call(),
          ),
        ).toBeUndefined();
        expect(f.mints).toBe(0);
        f.setItems([recorded]);
        expect(yield* f.get(unbound, app, call())).toBe("grant-1");
      }).pipe(Effect.scoped),
  );

  it.effect.each([{ show: null }, { suggest: null }, { show: null, suggest: null }])(
    "grants advertised optional-null handler arguments %j",
    (optional) =>
      Effect.gen(function* () {
        const f = yield* fixture;
        const raw = { app: "calendar", tool: "list-events", arguments: {}, ...optional };
        f.setItems([item("call-1", "turn-1", raw)]);
        const { result, headers } = yield* callThroughHandler(f, raw, call().metadata);
        expect(result.isError).not.toBe(true);
        expect(headers).toEqual(["grant-1"]);
        expect(f.mints).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    {},
    { callId: "call-1" },
    { threadId: "native-thread" },
    { callId: 1, threadId: "native-thread" },
    { callId: "call-1", threadId: 1 },
    { "claudecode/toolUseId": "" },
    { "claudecode/toolUseId": 1 },
    { "claudecode/toolUseId": "x".repeat(513) },
    { "agent-native/piToolCallId": "" },
    { "agent-native/piToolCallId": 1 },
    { "agent-native/piToolCallId": "x".repeat(513) },
    { "claudecode/toolUseId": "call-1", "agent-native/piToolCallId": "call-1" },
    { callId: "call-1", threadId: "native-thread", "agent-native/piToolCallId": "call-1" },
    { callId: "call-1", threadId: "native-thread", "claudecode/toolUseId": "call-1" },
  ])("refuses malformed identity %j", (metadata) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setItems([item()]);
      const pending = yield* f
        .get(unbound, app, { ...call(), metadata } as TurnGrants.HostedAppInvocation)
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("500 millis");
      expect(yield* Fiber.join(pending)).toBeUndefined();
      expect(f.mints).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    "completed",
    "failed",
    "finished",
    "replaced",
    "call changed",
    "thread changed",
    "credential rotated",
  ])("re-proves the leased item after %s", (state) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setItems([item()]);
      const prepared = yield* f.prepare(unbound, app, call());
      const grant = yield* prepared!;
      expect(grant?.id).toBe("grant-1");
      expect(yield* prepared!).toMatchObject({ id: "grant-1" });
      expect(yield* f.get(unbound, app, call())).toBeUndefined();
      if (state === "credential rotated") f.setCredential("new-credential");
      else
        f.setItems([
          {
            ...item(),
            ...(state === "completed" || state === "failed" ? { status: state } : {}),
            ...(state === "finished" ? { completedAt: DateTime.makeUnsafe(1) } : {}),
            ...(state === "replaced" ? { id: TurnItemId.make("replacement") } : {}),
            ...(state === "call changed"
              ? { nativeItemRef: { ...item().nativeItemRef!, nativeId: "other-call" } }
              : {}),
            ...(state === "thread changed" ? { threadId: ThreadId.make("other-thread") } : {}),
          },
        ]);
      expect(yield* grant!.isValid).toBe(false);
      expect(yield* prepared!).toBeUndefined();
      f.setCredential("credential");
      f.setItems([item("call-2")]);
      expect(yield* f.get(unbound, app, call("call-2"))).toBe("grant-1");
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("drops a proof that finishes while its mint is in flight", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setItems([item()]);
      const release = yield* Deferred.make<unknown>();
      f.setMint(Deferred.await(release));
      const prepared = yield* f.prepare(unbound, app, call());
      const pending = yield* prepared!.pipe(Effect.forkChild);
      yield* Queue.take(f.started);
      f.setItems([{ ...item(), status: "completed" }]);
      yield* Deferred.succeed(release, { grantId: "grant-1" });
      expect(yield* Fiber.join(pending)).toBeUndefined();
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("bounds preparation, acquisition and validation when projections stall", () =>
    Effect.gen(function* () {
      for (const phase of ["prepare", "acquire", "validate"] as const) {
        const f = yield* fixture;
        const prepared = phase === "prepare" ? undefined : yield* f.prepare();
        const grant = phase === "validate" ? yield* prepared! : undefined;
        f.stall();
        const finished = yield* Deferred.make<void>();
        const pending = yield* Effect.gen(function* () {
          const result = yield* phase === "prepare"
            ? f.prepare()
            : phase === "acquire"
              ? prepared!
              : grant!.isValid;
          yield* Deferred.succeed(finished, undefined);
          return result;
        }).pipe(Effect.forkChild);
        yield* Queue.take(f.reading);
        yield* TestClock.adjust("8 seconds");
        expect(yield* Deferred.isDone(finished)).toBe(true);
        expect(yield* Fiber.join(pending)).toBe(phase === "validate" ? false : undefined);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("binds the provider call id to its active run and canonical arguments once", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setItems([item()]);
      const proof = call("call-1", { arguments: { b: 2, a: 1 }, tool: "list-events" });
      const prepared = yield* f.prepare(unbound, app, proof);
      expect(prepared).toBeDefined();
      const grant = yield* prepared!;
      expect(grant?.id).toBe("grant-1");
      expect(yield* grant!.isValid).toBe(true);
      expect(yield* f.get(unbound, app, proof)).toBeUndefined();
      f.setCredential("rotated");
      expect(
        yield* f.get(
          { ...unbound, thread: { ...unbound.thread!, providerSessionId: "rotated" } },
          app,
          proof,
        ),
      ).toBeUndefined();
      expect(f.mints).toBe(1);
      f.setRuns([run("turn-1", "interrupted"), run("turn-2")]);
      expect(yield* grant!.isValid).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("never lends a new run's grant to an old call with identical arguments", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setRuns([run("turn-1", "interrupted"), run("turn-2")]);
      f.setItems([item("old"), item("new", "turn-2")]);
      expect(yield* f.get(unbound, app, call("new"))).toBe("grant-1");
      expect(yield* f.get(unbound, app, call("old"))).toBeUndefined();
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("matches identical concurrent calls to distinct provider items", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setItems([item("one"), item("two")]);
      expect(
        yield* Effect.all(
          [
            f.get(unbound, app, call("one")),
            f.get(unbound, app, call("two")),
            f.get(unbound, app, call("one")),
          ],
          { concurrency: "unbounded" },
        ),
      ).toEqual(["grant-1", "grant-1", undefined]);
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("waits for a committed matching item, bounded at 500 ms", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const pending = yield* f.get(unbound, app, call()).pipe(Effect.forkChild);
      yield* Deferred.await(f.observing);
      const recorded = item();
      f.setItems([recorded]);
      const processed = yield* Deferred.make<void>();
      yield* Queue.offer(f.itemLifecycle, {
        stored: {
          sequence: 1,
          commandId: null,
          event: {
            id: EventId.make("item-started"),
            threadId: ThreadId.make("thread"),
            type: "turn-item.updated",
            occurredAt: DateTime.makeUnsafe(0),
            payload: recorded,
          },
        },
        processed,
      });
      expect(yield* Fiber.join(pending)).toBe("grant-1");
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    "missing item",
    "wrong call id",
    "weak item ref",
    "wrong item driver",
    "subagent provider thread",
    "detached provider thread",
    "wrong provider instance",
    "weak thread ref",
    "wrong thread driver",
  ] as const)("omits grants for %s within the bound", (reason) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const recorded = item(reason === "wrong call id" ? "other-call" : "call-1");
      if (reason !== "missing item")
        f.setItems([
          {
            ...recorded,
            nativeItemRef: {
              ...recorded.nativeItemRef!,
              ...(reason === "weak item ref" ? { strength: "weak" as const } : {}),
              ...(reason === "wrong item driver"
                ? { driver: ProviderDriverKind.make(driver === "codex" ? "claudeAgent" : "codex") }
                : {}),
            },
          },
        ]);
      if (reason === "subagent provider thread")
        f.setProviderThread({ ownerNodeId: NodeId.make("child") });
      if (reason === "detached provider thread") f.setProviderThread({ providerSessionId: null });
      if (reason === "wrong provider instance")
        f.setProviderThread({ providerInstanceId: ProviderInstanceId.make("other") });
      if (reason === "weak thread ref" || reason === "wrong thread driver")
        f.setProviderThread({
          nativeThreadRef: {
            driver: ProviderDriverKind.make(
              reason === "wrong thread driver"
                ? driver === "codex"
                  ? "claudeAgent"
                  : "codex"
                : driver,
            ),
            nativeId: "native-thread",
            strength: reason === "weak thread ref" ? "weak" : "strong",
          },
        });
      const pending = yield* f.get(unbound, app, call()).pipe(Effect.forkChild);
      yield* Deferred.await(f.observing);
      yield* TestClock.adjust("500 millis");
      expect(yield* Fiber.join(pending)).toBeUndefined();
      expect(f.mints).toBe(0);
      f.setProviderThread({
        ownerNodeId: null,
        providerSessionId: ProviderSessionId.make("session"),
        providerInstanceId: invocation.thread!.providerInstanceId,
        nativeThreadRef: {
          driver: ProviderDriverKind.make(driver),
          nativeId: "native-thread",
          strength: "strong",
        },
      });
      f.setItems([item("later")]);
      expect(yield* f.get(unbound, app, call("later"))).toBe("grant-1");
    }).pipe(Effect.scoped),
  );

  it.effect("rejects different arguments for an existing provider call id", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setItems([item()]);
      const changed = { tool: "list-events", arguments: { a: 1, b: 3 } };
      expect(yield* f.get(unbound, app, call("call-1", changed))).toBeUndefined();
      expect(f.mints).toBe(0);
      expect(yield* f.get(unbound, app, call())).toBe("grant-1");
    }).pipe(Effect.scoped),
  );

  it.effect.each(["codex", "claudeAgent"] as const)(
    "%s reuses permission for a call over the storage limit, but not if its middle differs",
    (driver) =>
      Effect.gen(function* () {
        const args = (middle: string) => ({
          tool: "manage-event",
          arguments: { description: "x".repeat(100_000) + middle + "x".repeat(100_000) },
        });
        const f = yield* fixtureFor(driver);
        // The provider's item, as the server stores it.
        f.setItems([
          capProviderItemForStorage(itemFor(driver)("call-1", "turn-1", args("original"))),
        ]);
        expect(
          yield* f.get(unbound, app, callFor(driver)("call-1", args("modified"))),
        ).toBeUndefined();
        expect(f.mints).toBe(0);
        expect(yield* f.get(unbound, app, callFor(driver)("call-1", args("original")))).toBe(
          "grant-1",
        );
      }).pipe(Effect.scoped),
  );

  it.effect("single-flights concurrent calls per turn and app", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const release = yield* Deferred.make<unknown>();
      f.setMint(Deferred.await(release));
      const calls = yield* Effect.all([f.get(), f.get()], { concurrency: "unbounded" }).pipe(
        Effect.forkChild,
      );
      yield* Queue.take(f.started);
      yield* Deferred.succeed(release, { grantId: "shared" });
      expect(yield* Fiber.join(calls)).toEqual(["shared", "shared"]);
      expect(yield* f.get()).toBe("shared");
      expect(f.mints).toBe(1);
      expect(
        yield* f.get(invocation, { ...app, app: "mail", url: "https://apps.example/mail" }),
      ).toBeUndefined();
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("fences an interrupted mint from a new overlapping turn", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const release = yield* Deferred.make<unknown>();
      f.setMint(Deferred.await(release));
      const oldPrepared = yield* f.prepare();
      const old = yield* f.get().pipe(Effect.forkChild);
      yield* Queue.take(f.started);
      f.setRuns([run("turn-1", "interrupted"), run("turn-2")]);
      f.setMint(Effect.succeed({ grantId: "grant-2" }));
      expect(yield* f.get(forRun("turn-2"))).toBe("grant-2");
      yield* Deferred.succeed(release, { grantId: "grant-1" });
      expect(yield* Fiber.join(old)).toBeUndefined();
      expect(yield* oldPrepared!).toBeUndefined();
      expect(yield* f.get(forRun("turn-2"))).toBe("grant-2");
      expect(f.mints).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("never authorizes unknown or late originating runs with the current run's grant", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const unknown = {
        ...invocation,
        thread: { ...invocation.thread!, originatingRunId: undefined },
      };
      expect(yield* f.get(unknown)).toBeUndefined();
      f.setRuns([run("turn-1", "interrupted"), run("turn-2")]);
      expect(yield* f.get()).toBeUndefined();
      expect(f.mints).toBe(0);
      expect(yield* f.get(forRun("turn-2"))).toBe("grant-1");
      expect(yield* f.get()).toBeUndefined();
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    "run end",
    "provider terminal",
    "supersession",
    "thread deletion",
    "session detach",
    "session stop",
    "session error",
  ] as const)("permanently closes a captured grant on committed %s", (kind) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const prepared = yield* f.prepare();
      const grant = yield* prepared!;
      expect(grant?.id).toBe("grant-1");
      const processed = yield* Deferred.make<void>();
      const base = {
        id: EventId.make("exit"),
        threadId: invocation.thread!.threadId,
        occurredAt: DateTime.makeUnsafe(0),
      };
      if (kind === "supersession") f.setRuns([run("turn-2")]);
      const event =
        kind === "supersession"
          ? { ...base, type: "run.created" as const, payload: run("turn-2") }
          : kind === "run end" || kind === "provider terminal"
            ? {
                ...base,
                type: "run.updated" as const,
                payload: run("turn-1", kind === "run end" ? "completed" : "waiting"),
              }
            : kind === "thread deletion"
              ? {
                  ...base,
                  type: "thread.deleted" as const,
                  payload: idleThreadProjection(liveThreadShell(base.threadId)).thread,
                }
              : kind === "session detach"
                ? {
                    ...base,
                    type: "provider-session.detached" as const,
                    payload: { providerSessionId: session.id, detachedAt: base.occurredAt },
                  }
                : {
                    ...base,
                    type: "provider-session.updated" as const,
                    payload: {
                      ...session,
                      status: kind === "session stop" ? ("stopped" as const) : ("error" as const),
                    },
                  };
      yield* Queue.offer(f.lifecycle, {
        stored: { sequence: 1, commandId: null, event },
        processed,
      });
      yield* Deferred.await(processed);
      f.setRuns([run("turn-1")]);
      expect(yield* sentHeader(grant)).toBeNull();
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "rechecks lifetime and active ownership on a resolved grant without minting again",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        const prepared = yield* f.prepare();
        const grant = yield* prepared!;
        expect(yield* grant!.isValid).toBe(true);
        yield* TestClock.adjust("9 minutes");
        expect(yield* grant!.isValid).toBe(false);
        expect(f.mints).toBe(1);
        const next = yield* f.prepare(forRun("turn-2"));
        expect(next).toBeUndefined();
        f.setRuns([run("turn-1", "interrupted"), run("turn-2")]);
        const nextPrepared = yield* f.prepare(forRun("turn-2"));
        const nextGrant = yield* nextPrepared!;
        expect(yield* nextGrant!.isValid).toBe(true);
        f.setRuns([run("turn-2", "interrupted"), run("turn-3")]);
        expect(yield* nextGrant!.isValid).toBe(false);
        expect(f.mints).toBe(2);
      }).pipe(Effect.scoped),
  );

  it.effect("expires at nine minutes without reminting in the same turn", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      expect(yield* f.get()).toBe("grant-1");
      yield* TestClock.adjust("9 minutes");
      expect(yield* f.get()).toBeUndefined();
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("falls back once for each refused, unavailable, or malformed mint", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      for (const result of [
        { code: "mint_refused", httpStatus: 403 },
        { code: "sign_in_required" },
        { code: "pane_not_available" },
        {},
        { grantId: "bad\nheader" },
        ...["☃", "a\u0000b", "a b", "a\tb", "\x7f", "x".repeat(513), " padded ", "a\n"].map(
          (grantId) => ({ grantId }),
        ),
      ]) {
        const scope = forRun(`turn-${f.mints}`);
        f.setRuns([run(`turn-${f.mints}`)]);
        f.setMint(Effect.succeed(result));
        expect(
          yield* Effect.all([f.get(scope), f.get(scope)], { concurrency: "unbounded" }),
        ).toEqual([undefined, undefined]);
        expect(yield* f.get(scope)).toBeUndefined();
      }
      expect(f.mints).toBe(13);
      f.setRuns([run("broker-failure")]);
      f.setMint(Effect.die("disconnected"));
      expect(yield* f.get(forRun("broker-failure"))).toBeUndefined();
      expect(yield* f.get(forRun("broker-failure"))).toBeUndefined();
      expect(f.mints).toBe(14);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the shared mint alive when its first waiter is interrupted", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const release = yield* Deferred.make<unknown>();
      f.setMint(Deferred.await(release));
      const first = yield* f.get().pipe(Effect.forkChild);
      yield* Queue.take(f.started);
      yield* Fiber.interrupt(first);
      yield* Deferred.succeed(release, { grantId: "shared" });
      expect(yield* f.get()).toBe("shared");
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses missing, ended, ambiguous, or preview-disabled turns", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      expect(yield* f.get({ ...invocation, thread: undefined })).toBeUndefined();
      expect(yield* f.get({ ...invocation, capabilities: new Set() })).toBeUndefined();
      f.setRuns([]);
      expect(yield* f.get()).toBeUndefined();
      f.setRuns([run("completed", "completed")]);
      expect(yield* f.get()).toBeUndefined();
      f.setRuns([run("one"), run("two")]);
      expect(yield* f.get()).toBeUndefined();
      expect(f.mints).toBe(0);
    }).pipe(Effect.scoped),
  );
});

describe("app grants for Pi's own calls", () => {
  const raw = { app: "calendar", tool: "list-events", arguments: { day: "friday" } };
  const callFromPi = (piCallId: string, args: Record<string, unknown>) =>
    Effect.promise(async () => {
      const bridge = await loadMcpBridge({
        extraTools: [{ name: "agent_native_app_call", description: "Call an app." }],
      });
      await bridge.tools
        .find((tool) => tool.name === "mcp__t3-code__agent_native_app_call")!
        .execute(piCallId, args);
      return bridge.requests.at(-1)!.params as {
        arguments: Record<string, unknown>;
        _meta?: Record<string, unknown>;
      };
    });

  it.effect("carries a call from T3's Pi extension through to the app's grant header", () =>
    Effect.gen(function* () {
      const f = yield* fixtureFor("pi");
      f.setItems([itemFor("pi")("call-1", "turn-1", raw)]);
      const request = yield* callFromPi("call-1", raw);
      const { result, headers } = yield* callThroughHandler(f, request.arguments, request._meta);
      expect(result.isError).not.toBe(true);
      expect(headers).toEqual(["grant-1"]);
      // The same item can't vouch for a second request.
      const reused = yield* callThroughHandler(f, request.arguments, request._meta);
      expect(reused.headers).toEqual([null]);
    }).pipe(Effect.scoped),
  );

  it.effect("carries Calendar grants through the root loopback smoke override", () =>
    Effect.gen(function* () {
      const f = yield* fixtureFor("pi");
      const entry = yield* AgentNativeApps.AgentNativeApps.pipe(
        Effect.map((apps) => apps.find("calendar")!),
        Effect.provide(
          AgentNativeApps.layer.pipe(
            Layer.provide(AppActionApprovalState.layer),
            Layer.provide(
              Layer.mock(ServerSecretStore.ServerSecretStore)({
                get: () => Effect.succeedNone,
              }),
            ),
            Layer.provide(NodeCrypto.layer),
          ),
        ),
        Effect.provideService(HostProcess.Environment, {
          AGENT_NATIVE_DESKTOP_SMOKE: "1",
          AGENT_NATIVE_APP_URL_OVERRIDES: "calendar=http://127.0.0.1:8141",
        }),
      );
      expect(entry.mcpUrl).toBe("http://127.0.0.1:8141/mcp");
      const tools = ["rsvp-event", "manage-event"].map((name) => ({
        name,
        _meta: { "agent-native/userTurn": "direct" },
      }));
      const send = (tool: string, callId: string, runId: string) =>
        Effect.gen(function* () {
          const args = { app: "calendar", tool, arguments: {} };
          f.setItems([itemFor("pi")(callId, runId, args)]);
          const request = yield* callFromPi(callId, args);
          return yield* callThroughHandler(f, request.arguments, request._meta, entry, tools);
        });

      expect((yield* send("rsvp-event", "call-1", "turn-1")).headers).toEqual(["grant-1"]);
      expect((yield* send("manage-event", "call-2", "turn-1")).headers).toEqual(["grant-1"]);
      expect(f.mints).toBe(1);

      f.setRuns([run("turn-2")]);
      f.setMint(Effect.succeed({ grantId: "grant-2" }));
      expect((yield* send("rsvp-event", "call-3", "turn-2")).headers).toEqual(["grant-2"]);
      expect(f.mints).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("ignores a call id the model put in the arguments", () =>
    Effect.gen(function* () {
      const f = yield* fixtureFor("pi");
      const forged = {
        ...raw,
        arguments: {
          "agent-native/piToolCallId": "call-1",
          _meta: { "agent-native/piToolCallId": "call-1" },
        },
      };
      f.setItems([itemFor("pi")("call-1", "turn-1", forged)]);
      for (const metadata of [undefined, {}]) {
        const { headers } = yield* callThroughHandler(f, forged, metadata);
        expect(headers).toEqual([null]);
      }
      expect(f.mints).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a call made inside a script or another tool", () =>
    Effect.gen(function* () {
      const f = yield* fixtureFor("pi");
      f.setItems([{ ...itemFor("pi")("call-1"), parentItemId: TurnItemId.make("script") }]);
      expect(yield* f.get(unbound, app, callFor("pi")("call-1"))).toBeUndefined();
      expect(f.mints).toBe(0);
      f.setItems([itemFor("pi")("call-1")]);
      expect(yield* f.get(unbound, app, callFor("pi")("call-1"))).toBe("grant-1");
    }).pipe(Effect.scoped),
  );
});
