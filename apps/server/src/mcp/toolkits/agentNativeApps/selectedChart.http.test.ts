import { expect, it } from "@effect/vitest";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assistantDiscussionThreadPrefix } from "@t3tools/shared/alwaysOnPolicy";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";

import * as ActionReceipts from "../../../agentNativeApps/ActionReceipts.ts";
import * as AgentNativeApps from "../../../agentNativeApps/AgentNativeApps.ts";
import * as TurnGrants from "../../../agentNativeApps/TurnGrants.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpSessionRegistry from "../../McpSessionRegistry.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";

const environmentId = EnvironmentId.make("environment-selected-chart-test");
const TOOL = "agent_native_selected_chart";
const codex = ProviderInstanceId.make("codex");
const discussion = (name: string) =>
  ThreadId.make(assistantDiscussionThreadPrefix("posthog") + name);
const otherAppDiscussion = (name: string) =>
  ThreadId.make(assistantDiscussionThreadPrefix("figcraft") + name);
const chart = {
  selected: true,
  title: "Weekly signups",
  kind: "insight",
  metadata: { insightType: "trends", dateFrom: "-7d" },
} as const;

// One desktop that answers like the real one: only a thread it granted, only while selected.
const syntheticDesktop = (state: {
  granted: Set<string>;
  selected: boolean;
  override?: unknown;
  requests: Array<unknown>;
}) =>
  Effect.gen(function* () {
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const connected = yield* Deferred.make<void>();
    const events = yield* broker.connect({
      clientId: "synthetic-desktop",
      environmentId,
      supportedOperations: ["workspaceApp"],
    });
    yield* Stream.runForEach(events, (event) => {
      if (event.type === "connected") return Deferred.succeed(connected, undefined);
      state.requests.push(event.request.input);
      const answer =
        state.override !== undefined
          ? state.override
          : state.selected && state.granted.has(event.request.threadId)
            ? chart
            : { selected: false };
      return broker.respond({
        clientId: "synthetic-desktop",
        connectionId: event.connectionId,
        requestId: event.request.requestId,
        ok: true,
        result: answer,
      });
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
  });

it.effect(
  "lists and answers the chart read for its own mention discussion only, then stops at revocation",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const registry = yield* McpSessionRegistry.__testing.make().pipe(
          Effect.provideService(HttpServer.HttpServer, yield* HttpServer.HttpServer),
          Effect.provideService(
            ServerEnvironment.ServerEnvironment,
            ServerEnvironment.ServerEnvironment.of({
              getEnvironmentId: Effect.succeed(environmentId),
              getDescriptor: Effect.die("unused"),
            }),
          ),
          Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const tokenFor = (threadId: ThreadId, capabilities: ReadonlyArray<"preview">) =>
          registry
            .issue({ threadId, providerInstanceId: codex, capabilities: new Set(capabilities) })
            .pipe(Effect.map(({ config }) => config.authorizationHeader.replace(/^Bearer\s+/, "")));
        const owner = discussion("chart-a");
        const ownerToken = yield* tokenFor(owner, ["preview"]);
        const otherToken = yield* tokenFor(discussion("chart-b"), ["preview"]);
        const plainToken = yield* tokenFor(ThreadId.make("thread-ordinary"), ["preview"]);
        const otherAppToken = yield* tokenFor(otherAppDiscussion("canvas"), ["preview"]);
        const blindToken = yield* tokenFor(discussion("chart-blind"), []);

        const brokerContext = yield* Layer.build(
          PreviewAutomationBroker.layer.pipe(Layer.provide(NodeCrypto.layer)),
        );
        const settingsContext = yield* Layer.build(ServerSettings.layerTest());
        const serverLayer = McpHttpServer.layerMcpTransport(
          McpHttpServer.layerPosthogChartToolkit,
        ).pipe(
          Layer.provide(Layer.succeedContext(settingsContext)),
          Layer.provide(Layer.succeedContext(brokerContext)),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(Layer.mock(TurnGrants.TurnGrants)({})),
          Layer.provide(Layer.mock(ActionReceipts.ActionReceipts)({})),
          Layer.provide(
            Layer.mock(AgentNativeApps.AgentNativeApps)({
              lastTools: () => undefined,
              list: () => [],
              find: () => undefined,
              findPane: () => undefined,
              markRead: () => false,
              trackHeld: () => false,
            }),
          ),
          Layer.provide(Layer.succeed(McpSessionRegistry.McpSessionRegistry, registry)),
        );
        yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );

        const http = yield* HttpClient.HttpClient;
        const rpc = (token: string, method: string, params: object) =>
          Effect.gen(function* () {
            const headers = {
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${token}`,
            };
            const initialize = yield* http.post("/mcp", {
              headers,
              body: HttpBody.text(
                `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"synthetic","version":"1.0.0"}}}`,
                "application/json",
              ),
            });
            if (initialize.status !== 200) return { status: initialize.status } as const;
            const response = yield* http.post("/mcp", {
              headers: {
                ...headers,
                "mcp-session-id": initialize.headers["mcp-session-id"]!,
                "mcp-protocol-version": "2025-06-18",
              },
              body: HttpBody.text(
                JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                "application/json",
              ),
            });
            return {
              status: response.status,
              body: (yield* response.json) as {
                readonly result?: {
                  readonly tools?: ReadonlyArray<{ readonly name: string }>;
                  readonly structuredContent?: unknown;
                  readonly isError?: boolean;
                };
                readonly error?: { readonly message: string };
              },
            } as const;
          });
        const names = (token: string) =>
          rpc(token, "tools/list", {}).pipe(
            Effect.map((r) => ("body" in r ? r.body.result?.tools?.map((t) => t.name) : r.status)),
          );
        const read = (token: string) =>
          rpc(token, "tools/call", { name: TOOL, arguments: {} }).pipe(
            Effect.map((r) => ("body" in r ? r.body : r.status)),
          );

        // Discovery: only the chat a PostHog mention opened, and only if it may look at the pane.
        expect(yield* names(ownerToken)).toContain(TOOL);
        expect(yield* names(otherToken)).toContain(TOOL);
        expect(yield* names(plainToken)).not.toContain(TOOL);
        expect(yield* names(otherAppToken)).not.toContain(TOOL);
        expect(yield* names(blindToken)).not.toContain(TOOL);

        // No desktop is connected: an unanswered read is "nothing selected", never an error leak.
        expect(yield* read(ownerToken)).toMatchObject({
          result: { structuredContent: { selected: false } },
        });

        const desktop = {
          granted: new Set<string>([owner]),
          selected: true,
          requests: [] as Array<unknown>,
        } as {
          granted: Set<string>;
          selected: boolean;
          override?: unknown;
          requests: Array<unknown>;
        };
        yield* syntheticDesktop(desktop).pipe(Effect.provide(Layer.succeedContext(brokerContext)));

        // The granted discussion reads exactly the bounded chart, over the narrow request.
        expect(yield* read(ownerToken)).toMatchObject({
          result: { structuredContent: chart },
        });
        expect(desktop.requests).toEqual([{ operation: "readSelection", app: "posthog" }]);

        // Wrong session: another discussion, an ordinary thread and a blind credential get nothing.
        expect(yield* read(otherToken)).toMatchObject({
          result: { structuredContent: { selected: false } },
        });
        expect(yield* read(plainToken)).toMatchObject({
          error: { message: `Tool '${TOOL}' not found` },
        });
        expect(yield* read(otherAppToken)).toMatchObject({
          error: { message: `Tool '${TOOL}' not found` },
        });
        expect(yield* read(blindToken)).toMatchObject({
          error: { message: `Tool '${TOOL}' not found` },
        });

        // Deselect, navigate away, close or sign out all reach the tool as "not selected".
        desktop.selected = false;
        expect(yield* read(ownerToken)).toMatchObject({
          result: { structuredContent: { selected: false } },
        });

        // A desktop that answers with anything else, or with extra fields, leaks nothing.
        desktop.override = { selected: true, title: "x", kind: "dashboard", metadata: {} };
        expect(yield* read(ownerToken)).toMatchObject({
          result: { structuredContent: { selected: false } },
        });
        desktop.override = { ...chart, token: "secret", apiKey: "secret" };
        const stripped = yield* read(ownerToken);
        expect(JSON.stringify(stripped)).not.toContain("secret");
        expect(stripped).toMatchObject({ result: { structuredContent: chart } });
        delete desktop.override;

        // Revoking the thread's credential ends access at the transport.
        yield* registry.revokeThread(owner);
        expect(yield* read(ownerToken)).toBe(401);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
