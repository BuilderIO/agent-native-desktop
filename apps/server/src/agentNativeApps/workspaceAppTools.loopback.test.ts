// @effect-diagnostics nodeBuiltinImport:off -- A real HTTP fixture on an ephemeral loopback port.
// @effect-diagnostics globalFetchInEffect:off -- The pane stub approves the fixture's device page over loopback.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { connectedWorkspaceId } from "@agent-native/shell/appProfile";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ActionReceipts from "./ActionReceipts.ts";
import * as AgentNativeApps from "./AgentNativeApps.ts";
import * as TurnGrants from "./TurnGrants.ts";

/**
 * Real toolkit handlers and a real AgentNativeApps service talking JSON-RPC to a synthetic
 * workspace app on an ephemeral 127.0.0.1 port. Only the desktop pane, thread store, turn grants
 * and receipts are stubbed, so the credential and listing lifecycle runs end to end.
 */

class SyntheticApp {
  /** A new epoch is a new account: it has its own token and its own tools. */
  epoch = 1;
  /** Holds the next tools/list answer until released, so a listing can be in flight. */
  listingGate: Promise<void> = Promise.resolve();
  callGate: Promise<void> = Promise.resolve();
  callStatus = 200;
  calls = 0;
  writable = false;
  deviceStarts = 0;
  readonly listings: Array<string> = [];
  readonly approved = new Set<string>();
  private readonly waiters: Array<() => void> = [];
  token = () => `token-${this.epoch}`;
  toolName = () => `epoch-${this.epoch}-only`;
  changed = () => this.waiters.splice(0).forEach((check) => check());
  until = (done: () => boolean) =>
    new Promise<void>((resolve) => {
      const check = () => (done() ? resolve() : void this.waiters.push(check));
      check();
    });
}

const startApp = (app: SyntheticApp) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const server = NodeHttp.createServer((req, res) => {
        void (async () => {
          const chunks: Array<Buffer> = [];
          for await (const chunk of req) chunks.push(chunk as Buffer);
          const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
          const reply = (status: number, value: unknown) => {
            res.writeHead(status, { "content-type": "application/json" });
            res.end(JSON.stringify(value));
          };
          const origin = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
          const route = new URL(req.url ?? "/", origin).pathname;
          if (route === "/notes/mcp/connect/device/start") {
            app.deviceStarts++;
            app.changed();
            return reply(200, {
              device_code: `device-${app.epoch}`,
              verification_uri_complete: `${origin}/notes/mcp/connect`,
              interval: 1,
              expires_in: 600,
            });
          }
          if (route === "/notes/mcp/connect/device/poll")
            return reply(
              200,
              app.approved.has(body.device_code)
                ? { status: "approved", token: app.token() }
                : { status: "pending" },
            );
          if (route === "/notes/mcp/connect") {
            app.approved.add(`device-${app.epoch}`);
            return reply(200, {});
          }
          if (req.headers.authorization !== `Bearer ${app.token()}`) return reply(401, {});
          if (body.method === "tools/call") {
            app.calls++;
            app.changed();
            const status = app.callStatus;
            await app.callGate;
            return reply(status, {
              jsonrpc: "2.0",
              id: body.id,
              result: {
                content: [{ type: "text", text: "notes result" }],
                structuredContent: { scope: "notes" },
              },
            });
          }
          if (body.method !== "tools/list")
            return reply(200, { jsonrpc: "2.0", id: body.id, result: {} });
          const tools = [
            {
              name: app.toolName(),
              description: app.toolName(),
              annotations: { readOnlyHint: true },
            },
            ...(app.writable
              ? [
                  {
                    name: "create-note",
                    description: "Create a note",
                    inputSchema: { type: "object" },
                  },
                ]
              : []),
          ];
          app.listings.push(app.toolName());
          app.changed();
          await app.listingGate;
          return reply(200, { jsonrpc: "2.0", id: body.id, result: { tools } });
        })();
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return {
        server,
        origin: `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`,
      };
    }),
    ({ server }) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
  );

const scope = {
  environmentId: EnvironmentId.make("environment-loopback"),
  requestNamespace: "provider-session-loopback",
  thread: {
    threadId: ThreadId.make("thread-loopback"),
    providerSessionId: "provider-session-loopback",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set<McpInvocationContext.McpCapability>(["preview"]),
  issuedAt: 1,
} as McpInvocationContext.McpInvocationScope;
const mcpClient = McpSchema.McpServerClient.of({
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

const secrets = new Map<string, Uint8Array>();
const secretName = (key: string) => `agent-native-app-${encodeURIComponent(key)}`;

/** The signed-in desktop approves the app's device page, as the real pane does. */
const approvingPane = Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({
  connect: () => Effect.die("connect not used"),
  focusHost: () => Effect.void,
  respond: () => Effect.void,
  invoke: ((request: PreviewAutomationBroker.PreviewAutomationInvokeInput) => {
    const input = request.input as {
      operation?: string;
      approvalUrl?: string;
      app: string;
      baseUrl: string;
    };
    return input.operation === "approveDevice"
      ? Effect.promise(async () => {
          await fetch(input.approvalUrl!, { method: "POST" });
          return { approved: true };
        })
      : Effect.succeed(
          input.operation === "liveContext"
            ? {}
            : { app: input.app, url: input.baseUrl, title: "Notes", screen: "Notes" },
        );
  }) as PreviewAutomationBroker.PreviewAutomationBroker["Service"]["invoke"],
});

const harness = McpHttpServer.layerAgentNativeAppsToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(AgentNativeApps.layer),
  Layer.provideMerge(approvingPane),
  Layer.provideMerge(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
    }),
  ),
  Layer.provide(Layer.succeed(TurnGrants.TurnGrants, { prepare: () => Effect.undefined })),
  Layer.provide(
    Layer.mock(ActionReceipts.ActionReceipts)({
      record: (entry, { label }) =>
        Effect.succeed({ appId: entry.app, label, undo: { id: "recorded" } }),
    }),
  ),
  Layer.provide(
    Layer.mock(ServerSecretStore.ServerSecretStore)({
      get: (name: string) => Effect.succeed(Option.fromNullishOr(secrets.get(name))),
      set: (name: string, value: Uint8Array) => Effect.sync(() => void secrets.set(name, value)),
      remove: (name: string) => Effect.sync(() => void secrets.delete(name)),
    }),
  ),
  Layer.provide(ServerSettings.layerTest({ showLabsApps: true, workspaceAppsNoApprovals: false })),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-workspace-loopback-" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** A connected workspace whose only app, `notes`, is already signed in with the app's first token. */
const withNotesApp = <A, E>(
  program: (context: {
    readonly app: SyntheticApp;
    readonly key: string;
    readonly apps: AgentNativeApps.AgentNativeApps["Service"];
    readonly catalog: (connected: boolean) => Effect.Effect<void>;
    readonly tool: (
      name: string,
      args: Record<string, unknown>,
    ) => Effect.Effect<
      McpSchema.CallToolResult,
      McpSchema.InternalError | McpSchema.InvalidParams | McpSchema.McpErrorBase,
      McpServer.McpServer
    >;
    readonly signedIn: () => boolean;
  }) => Effect.Effect<A, E, McpServer.McpServer>,
) =>
  Effect.gen(function* () {
    secrets.clear();
    const app = new SyntheticApp();
    const { origin } = yield* startApp(app);
    const apps = yield* AgentNativeApps.AgentNativeApps;
    const workspaceId = connectedWorkspaceId(origin);
    const key = `${workspaceId}:notes`;
    const catalog = (connected: boolean) =>
      apps.setCatalog({
        apps: [],
        workspaces: connected
          ? [
              {
                origin,
                workspaceId,
                displayName: "Synthetic",
                apps: [{ path: "/notes", name: "notes" }],
              },
            ]
          : [],
      });
    yield* catalog(true);
    secrets.set(
      secretName(key),
      new TextEncoder().encode(
        JSON.stringify({
          mcpUrl: `${origin}/notes/mcp`,
          headers: { Authorization: `Bearer ${app.token()}` },
        }),
      ),
    );
    const tool = (name: string, args: Record<string, unknown>) =>
      McpServer.McpServer.pipe(
        Effect.flatMap((server) => server.callTool({ name, arguments: { app: key, ...args } })),
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
    return yield* program({
      app,
      key,
      apps,
      catalog,
      tool,
      signedIn: () => secrets.has(secretName(key)),
    });
  }).pipe(Effect.provide(harness), Effect.scoped);

const listedTools = (result: McpSchema.CallToolResult) =>
  (
    (result.structuredContent as { tools?: ReadonlyArray<{ name: string }> } | undefined)?.tools ??
    []
  ).map((tool) => tool.name);

it.live("lists the new credential's tools after a 401 and re-approval", () =>
  withNotesApp(({ app, tool, signedIn }) =>
    Effect.gen(function* () {
      expect(listedTools(yield* tool("agent_native_app_tools", {}))).toEqual(["epoch-1-only"]);
      app.epoch = 2;
      yield* tool("agent_native_app_call", { tool: "epoch-1-only" }).pipe(Effect.ignore);
      expect(signedIn()).toBe(false);
      expect(listedTools(yield* tool("agent_native_app_tools", {}))).toEqual(["epoch-2-only"]);
    }),
  ),
);

it.live("forgets credentials only when the whole workspace is removed", () =>
  withNotesApp(({ app, apps, catalog, tool, signedIn }) =>
    Effect.gen(function* () {
      expect(listedTools(yield* tool("agent_native_app_tools", {}))).toEqual(["epoch-1-only"]);
      // A refresh with the same workspace, or one that does not mention workspaces, keeps the sign-in.
      yield* catalog(true);
      yield* apps.setCatalog({ apps: [{ path: "/design", name: "Design" }] });
      expect(apps.find("design")?.name).toBe("Design");
      expect(signedIn()).toBe(true);
      expect(listedTools(yield* tool("agent_native_app_tools", {}))).toEqual(["epoch-1-only"]);
      expect(app.listings).toHaveLength(1);
      yield* Effect.gen(function* () {
        expect(listedTools(yield* tool("agent_native_app_tools", {}))).toEqual(["epoch-1-only"]);
        expect(
          (yield* tool("agent_native_app_call", { tool: app.toolName() })).structuredContent,
        ).toMatchObject({ status: "ok" });
        expect(app.calls).toBe(1);
        expect(app.deviceStarts).toBe(0);
      }).pipe(Effect.provide(Layer.fresh(harness)));
      // Removing the workspace is a disconnect: a different account at the same origin starts over.
      yield* catalog(false);
      expect(signedIn()).toBe(false);
      app.epoch = 2;
      yield* catalog(true);
      expect(listedTools(yield* tool("agent_native_app_tools", {}))).toEqual(["epoch-2-only"]);
      expect(signedIn()).toBe(true);
    }),
  ),
);

it.live("discards a listing that finishes after the credential changed", () =>
  withNotesApp(({ app, catalog, tool }) =>
    Effect.gen(function* () {
      let release!: () => void;
      app.listingGate = new Promise<void>((resolve) => (release = resolve));
      const slow = yield* Effect.forkChild(tool("agent_native_app_tools", {}));
      yield* Effect.promise(() => app.until(() => app.listings.length === 1));
      yield* catalog(false);
      app.epoch = 2;
      app.listingGate = Promise.resolve();
      yield* catalog(true);
      expect(listedTools(yield* tool("agent_native_app_tools", {}))).toEqual(["epoch-2-only"]);
      release();
      expect((yield* Fiber.join(slow)).isError).toBe(true);
      expect(listedTools(yield* tool("agent_native_app_tools", {}))).toEqual(["epoch-2-only"]);
    }),
  ),
);

it.live("stores no credential for an approval that finishes after the workspace was removed", () =>
  withNotesApp(({ app, key, apps, catalog, signedIn }) =>
    Effect.gen(function* () {
      secrets.delete(secretName(key));
      const waiting = yield* Effect.forkChild(
        apps.connect(apps.find(key)!, () => Effect.succeed(true)),
      );
      yield* Effect.promise(() => app.until(() => app.deviceStarts === 1));
      yield* catalog(false);
      app.approved.add("device-1");
      const outcome = yield* Fiber.join(waiting).pipe(Effect.result);
      expect(outcome._tag === "Failure" || outcome.success.status !== "connected").toBe(true);
      expect(signedIn()).toBe(false);
    }),
  ),
);

it.live.each([200, 401])("ignores a late %i from the previous account", (status) =>
  withNotesApp(({ app, catalog, tool, signedIn }) =>
    Effect.gen(function* () {
      let release!: () => void;
      app.callStatus = status;
      app.callGate = new Promise<void>((resolve) => (release = resolve));
      const slow = yield* Effect.forkChild(tool("agent_native_app_call", { tool: app.toolName() }));
      yield* Effect.promise(() => app.until(() => app.calls === 1));
      yield* catalog(false);
      app.epoch++;
      yield* catalog(true);
      yield* tool("agent_native_app_tools", {});
      release();
      expect((yield* Fiber.join(slow)).isError).toBe(true);
      expect(signedIn()).toBe(true);
      app.callStatus = 200;
      expect(
        (yield* tool("agent_native_app_call", { tool: app.toolName() })).structuredContent,
      ).toMatchObject({ status: "ok" });
    }),
  ),
);

it.live.each(["reconnect", "account change"])("renews approvals after %s", (change) =>
  withNotesApp(({ app, apps, key, catalog, tool }) =>
    Effect.gen(function* () {
      app.writable = true;
      const write = { tool: "create-note", arguments: { title: "one" } };
      const call = tool("agent_native_app_call", write);
      const threadId = ThreadId.make("thread-loopback");
      const environment = "environment-loopback";
      expect((yield* call).structuredContent).toMatchObject({ status: "error" });
      expect((yield* call).structuredContent).toMatchObject({ status: "needs_approval" });
      const [approval] = yield* apps.listActionApprovals({ threadId }, environment);
      yield* apps.decideActionApproval(
        { threadId, id: approval!.id, app: key, ...write, decision: "approve" },
        environment,
      );
      const other = { ...write, arguments: { title: "two" } };
      yield* tool("agent_native_app_call", other);
      const [pending] = yield* apps.listActionApprovals({ threadId }, environment);
      const entry = apps.list().find((item) => item.app === key)!;
      const saved = Option.getOrThrow(yield* apps.storedConnection(entry));
      const oldTool = app.toolName();
      app.epoch++;
      if (change === "reconnect") {
        yield* catalog(false);
        yield* catalog(true);
      } else {
        expect((yield* tool("agent_native_app_call", { tool: oldTool })).isError).toBe(true);
      }
      expect(yield* apps.listActionApprovals({ threadId }, environment)).toEqual([]);
      yield* tool("agent_native_app_tools", {});
      expect((yield* apps.describe(entry, saved).pipe(Effect.flip)).kind).toBe("unavailable");
      expect(
        (yield* apps
          .decideActionApproval(
            { threadId, id: pending!.id, app: key, ...other, decision: "approve" },
            environment,
          )
          .pipe(Effect.flip)).reason,
      ).toBe("not_found");
      expect((yield* call).structuredContent).toMatchObject({ status: "error" });
      expect((yield* call).structuredContent).toMatchObject({ status: "needs_approval" });
      expect(app.calls).toBe(0);
      const [fresh] = yield* apps.listActionApprovals({ threadId }, environment);
      expect(fresh!.id).not.toBe(approval!.id);
      yield* apps.decideActionApproval(
        { threadId, id: fresh!.id, app: key, ...write, decision: "approve" },
        environment,
      );
      yield* catalog(true);
      expect((yield* call).structuredContent).toMatchObject({ status: "ok" });
      expect(app.calls).toBe(1);
    }),
  ),
);
