// oxlint-disable effecttsgo/node-builtin-import -- A real HTTP fixture on an ephemeral loopback port.
// oxlint-disable effecttsgo/global-fetch-in-effect -- The pane stub approves the fixture's device page over loopback.
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { connectedWorkspaceId } from "@agent-native/shell/appProfile";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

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
  /** Identifies which synthetic workspace answered a call. */
  workspaceLabel = "notes";
  /** When true, older epochs' Bearer tokens stay valid (HTTP 200) instead of returning 401. */
  keepOldTokensValid = false;
  /** When true, every request fails as unreachable (simulates offline reopen on the same port). */
  offline = false;
  /** Holds the next tools/list answer until released, so a listing can be in flight. */
  listingGate: Promise<void> = Promise.resolve();
  callGate: Promise<void> = Promise.resolve();
  deviceStartGate: Promise<void> = Promise.resolve();
  devicePollGate: Promise<void> = Promise.resolve();
  callStatus = 200;
  calls = 0;
  writable = false;
  deviceStarts = 0;
  devicePolls = 0;
  readonly seenTokens: Array<string> = [];
  readonly listings: Array<string> = [];
  readonly approved = new Set<string>();
  readonly pollStatusByDevice = new Map<string, string>();
  private readonly waiters: Array<() => void> = [];
  token = (epoch = this.epoch) => `token-${epoch}`;
  toolName = (epoch = this.epoch) => `epoch-${epoch}-only`;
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
        if (app.offline) {
          req.socket.destroy();
          return;
        }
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
            const startedEpoch = app.epoch;
            app.deviceStarts++;
            app.changed();
            await app.deviceStartGate;
            return reply(200, {
              device_code: `device-${startedEpoch}`,
              verification_uri_complete: `${origin}/notes/mcp/connect`,
              interval: 1,
              expires_in: 600,
            });
          }
          if (route === "/notes/mcp/connect/device/poll") {
            app.devicePolls++;
            app.changed();
            await app.devicePollGate;
            const deviceCode = String(body.device_code ?? "");
            const override = app.pollStatusByDevice.get(deviceCode);
            if (override) return reply(200, { status: override });
            const matchedEpoch = /^device-(\d+)$/.exec(deviceCode)?.[1];
            const tokenEpoch =
              app.keepOldTokensValid && matchedEpoch ? Number(matchedEpoch) : app.epoch;
            return reply(
              200,
              app.approved.has(deviceCode)
                ? { status: "approved", token: app.token(tokenEpoch) }
                : { status: "pending" },
            );
          }
          if (route === "/notes/mcp/connect") {
            app.approved.add(`device-${app.epoch}`);
            return reply(200, {});
          }
          const authHeader = req.headers.authorization ?? "";
          const authMatch = /^Bearer token-(\d+)$/.exec(authHeader);
          const requestEpoch = authMatch ? Number(authMatch[1]) : undefined;
          const authorized =
            requestEpoch !== undefined &&
            (requestEpoch === app.epoch ||
              (app.keepOldTokensValid && requestEpoch >= 1 && requestEpoch <= app.epoch));
          if (!authorized) return reply(401, {});
          if (body.method === "tools/call") {
            app.calls++;
            app.seenTokens.push(authHeader);
            app.changed();
            const status = app.callStatus;
            await app.callGate;
            return reply(status, {
              jsonrpc: "2.0",
              id: body.id,
              result: {
                content: [
                  {
                    type: "text",
                    text: `${app.workspaceLabel} result (epoch ${requestEpoch})`,
                  },
                ],
                structuredContent: {
                  scope: app.workspaceLabel,
                  epoch: requestEpoch,
                },
              },
            });
          }
          if (body.method !== "tools/list")
            return reply(200, { jsonrpc: "2.0", id: body.id, result: {} });
          const tools = [
            {
              name: app.toolName(requestEpoch),
              description: app.toolName(requestEpoch),
              annotations: { readOnlyHint: true },
            },
            ...(app.writable
              ? [
                  {
                    name: "create-note",
                    description: "Create a note",
                    inputSchema: { type: "object" },
                  },
                  {
                    name: "rename-notebook",
                    description: "Rename a notebook destructively",
                    inputSchema: { type: "object" },
                    annotations: { destructiveHint: true },
                  },
                ]
              : []),
          ];
          app.listings.push(app.toolName(requestEpoch));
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
  Layer.provide(Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/projects" })),
  Layer.provideMerge(AgentNativeApps.layer),
  Layer.provideMerge(approvingPane),
  Layer.provideMerge(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
    }),
  ),
  Layer.provide(
    Layer.succeed(TurnGrants.TurnGrants, {
      prepare: () => Effect.undefined,
      canvasRun: () => Effect.undefined,
    }),
  ),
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
      // Name alone does not trigger appActionAsksThePerson; approval comes from destructiveHint.
      const flagged = { tool: "rename-notebook", arguments: { title: "one" } };
      const call = tool("agent_native_app_call", flagged);
      const threadId = ThreadId.make("thread-loopback");
      const environment = "environment-loopback";
      expect((yield* call).structuredContent).toMatchObject({ status: "error" });
      expect((yield* call).structuredContent).toMatchObject({ status: "needs_approval" });
      const [approval] = yield* apps.listActionApprovals({ threadId }, environment);
      yield* apps.decideActionApproval(
        { threadId, id: approval!.id, app: key, ...flagged, decision: "approve" },
        environment,
      );
      const other = { ...flagged, arguments: { title: "two" } };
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
        { threadId, id: fresh!.id, app: key, ...flagged, decision: "approve" },
        environment,
      );
      yield* catalog(true);
      expect((yield* call).structuredContent).toMatchObject({ status: "ok" });
      expect(app.calls).toBe(1);
    }),
  ),
);

it.live(
  "runs cold reads and routine create-note without approval while gating cold and post-reconnect destructiveHint tools",
  () =>
    withNotesApp(({ app, apps, catalog, tool }) =>
      Effect.gen(function* () {
        app.writable = true;
        const threadId = ThreadId.make("thread-loopback");
        const environment = "environment-loopback";

        // Cold read without prior agent_native_app_tools discovery runs without approval.
        expect(
          (yield* tool("agent_native_app_call", { tool: app.toolName() })).structuredContent,
        ).toMatchObject({ status: "ok" });

        // Cold routine create-note (no destructiveHint) runs without approval after schema read.
        const createNote = { tool: "create-note", arguments: { title: "routine" } };
        expect((yield* tool("agent_native_app_call", createNote)).structuredContent).toMatchObject({
          status: "error",
        });
        expect((yield* tool("agent_native_app_call", createNote)).structuredContent).toMatchObject({
          status: "ok",
        });
        expect(yield* apps.listActionApprovals({ threadId }, environment)).toEqual([]);
        expect(app.calls).toBe(2);

        // Cold explicitly flagged tool (name alone does not match appActionAsksThePerson) requires approval.
        const flagged = { tool: "rename-notebook", arguments: { title: "flagged" } };
        expect((yield* tool("agent_native_app_call", flagged)).structuredContent).toMatchObject({
          status: "error",
        });
        expect((yield* tool("agent_native_app_call", flagged)).structuredContent).toMatchObject({
          status: "needs_approval",
        });
        expect(app.calls).toBe(2);

        // After reconnect clears cached descriptions, repeat cold path without agent_native_app_tools.
        app.epoch++;
        yield* catalog(false);
        yield* catalog(true);
        expect(yield* apps.listActionApprovals({ threadId }, environment)).toEqual([]);

        // Post-reconnect cold read and routine create-note still run without approval.
        expect(
          (yield* tool("agent_native_app_call", { tool: app.toolName() })).structuredContent,
        ).toMatchObject({ status: "ok" });
        expect((yield* tool("agent_native_app_call", createNote)).structuredContent).toMatchObject({
          status: "error",
        });
        expect((yield* tool("agent_native_app_call", createNote)).structuredContent).toMatchObject({
          status: "ok",
        });
        expect(app.calls).toBe(4);

        // Post-reconnect cold flagged tool still resolves live declarations and requires approval.
        expect((yield* tool("agent_native_app_call", flagged)).structuredContent).toMatchObject({
          status: "error",
        });
        expect((yield* tool("agent_native_app_call", flagged)).structuredContent).toMatchObject({
          status: "needs_approval",
        });
        expect(app.calls).toBe(4);
      }),
    ),
);

/** Two synthetic workspaces that each expose a same-named `notes` app on independent loopback ports. */
const withTwoSyntheticWorkspaces = <A, E>(
  program: (context: {
    readonly alpha: SyntheticApp;
    readonly beta: SyntheticApp;
    readonly alphaOrigin: string;
    readonly betaOrigin: string;
    readonly alphaId: string;
    readonly betaId: string;
    readonly alphaKey: string;
    readonly betaKey: string;
    readonly apps: AgentNativeApps.AgentNativeApps["Service"];
    readonly setCatalog: (options?: {
      readonly alphaAccount?: string | null | undefined;
      readonly betaAccount?: string | null | undefined;
      readonly includeAlpha?: boolean;
      readonly includeBeta?: boolean;
      readonly labsAccount?: string | null | undefined;
    }) => Effect.Effect<void>;
    readonly tool: (
      name: string,
      args: Record<string, unknown>,
    ) => Effect.Effect<
      McpSchema.CallToolResult,
      McpSchema.InternalError | McpSchema.InvalidParams | McpSchema.McpErrorBase,
      McpServer.McpServer
    >;
    readonly signedIn: (key: string) => boolean;
  }) => Effect.Effect<A, E, McpServer.McpServer>,
) =>
  Effect.gen(function* () {
    secrets.clear();
    const alpha = new SyntheticApp();
    alpha.workspaceLabel = "alpha-notes";
    const beta = new SyntheticApp();
    beta.workspaceLabel = "beta-notes";
    const { origin: alphaOrigin } = yield* startApp(alpha);
    const { origin: betaOrigin } = yield* startApp(beta);
    const apps = yield* AgentNativeApps.AgentNativeApps;
    const alphaId = connectedWorkspaceId(alphaOrigin);
    const betaId = connectedWorkspaceId(betaOrigin);
    const alphaKey = `${alphaId}:notes`;
    const betaKey = `${betaId}:notes`;
    const setCatalog = (
      options: {
        readonly alphaAccount?: string | null | undefined;
        readonly betaAccount?: string | null | undefined;
        readonly includeAlpha?: boolean;
        readonly includeBeta?: boolean;
        readonly labsAccount?: string | null | undefined;
      } = {},
    ) =>
      apps.setCatalog({
        apps: [],
        ...(options.labsAccount === undefined ? {} : { account: options.labsAccount }),
        workspaces: [
          ...(options.includeAlpha === false
            ? []
            : [
                {
                  origin: alphaOrigin,
                  workspaceId: alphaId,
                  displayName: "Alpha Synthetic",
                  ...(options.alphaAccount === undefined ? {} : { account: options.alphaAccount }),
                  apps: [{ path: "/notes", name: "Notes" }],
                },
              ]),
          ...(options.includeBeta === false
            ? []
            : [
                {
                  origin: betaOrigin,
                  workspaceId: betaId,
                  displayName: "Beta Synthetic",
                  ...(options.betaAccount === undefined ? {} : { account: options.betaAccount }),
                  apps: [{ path: "/notes", name: "Notes" }],
                },
              ]),
        ],
      });
    yield* setCatalog({ alphaAccount: "acct-alpha-1", betaAccount: "acct-beta-1" });
    const seedToken = (key: string, origin: string, token: string) =>
      secrets.set(
        secretName(key),
        new TextEncoder().encode(
          JSON.stringify({
            mcpUrl: `${origin}/notes/mcp`,
            headers: { Authorization: `Bearer ${token}` },
          }),
        ),
      );
    seedToken(alphaKey, alphaOrigin, alpha.token());
    seedToken(betaKey, betaOrigin, beta.token());
    const tool = (name: string, args: Record<string, unknown>) =>
      McpServer.McpServer.pipe(
        Effect.flatMap((server) => server.callTool({ name, arguments: args })),
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
    return yield* program({
      alpha,
      beta,
      alphaOrigin,
      betaOrigin,
      alphaId,
      betaId,
      alphaKey,
      betaKey,
      apps,
      setCatalog,
      tool,
      signedIn: (key: string) => secrets.has(secretName(key)),
    });
  }).pipe(Effect.provide(harness), Effect.scoped);

it.live("binds a workspace read to one approval across reopen and identical reapproval", () =>
  withTwoSyntheticWorkspaces(({ apps, alpha, alphaKey, betaKey, tool, setCatalog }) =>
    Effect.gen(function* () {
      const entry = apps.find(alphaKey)!;
      const sibling = apps.find(betaKey)!;
      // The fixture starts with unversioned records. Only a new approval can bind a read.
      expect(yield* apps.isConnected(entry)).toBe(true);
      expect(yield* apps.currentConnectionRevision(entry)).toEqual(Option.none());
      const approve = (app: string) => {
        secrets.delete(secretName(app));
        return tool("agent_native_app_tools", { app });
      };
      yield* approve(alphaKey);
      yield* approve(betaKey);
      const first = Option.getOrThrow(yield* apps.currentConnectionRevision(entry));
      const other = Option.getOrThrow(yield* apps.currentConnectionRevision(sibling));
      const unexpected = () => Effect.die("unexpected read");
      expect(yield* apps.withCurrentConnection(sibling, first, unexpected)).toEqual(Option.none());

      const caller = {
        environmentId: scope.environmentId,
        requestNamespace: scope.requestNamespace,
        threadId: scope.thread?.threadId,
        providerInstanceId: scope.thread?.providerInstanceId,
      } satisfies AgentNativeApps.AppActionCaller;
      yield* Effect.gen(function* () {
        const reopened = yield* AgentNativeApps.AgentNativeApps;
        const current = reopened.find(alphaKey)!;
        expect(yield* reopened.currentConnectionRevision(current)).toEqual(Option.some(first));
        const result = yield* reopened.withCurrentConnection(current, first, (connection) =>
          reopened
            .describe(current, connection)
            .pipe(
              Effect.flatMap(() =>
                reopened.call(current, connection, alpha.toolName(), {}, caller),
              ),
            ),
        );
        expect(Option.getOrThrow(result).structured).toMatchObject({
          scope: "alpha-notes",
          epoch: 1,
        });
      }).pipe(Effect.provide(Layer.fresh(harness)));

      // Reapprove the very same identity and endpoint while an earlier read is in progress.
      const reply = Promise.withResolvers<void>();
      alpha.callGate = reply.promise;
      const pending = yield* Effect.forkChild(
        apps.withCurrentConnection(entry, first, (connection) =>
          apps.call(entry, connection, alpha.toolName(), {}, caller),
        ),
      );
      yield* Effect.promise(() => alpha.until(() => alpha.calls === 2));
      yield* approve(alphaKey);
      reply.resolve();
      expect(yield* Fiber.join(pending)).toEqual(Option.none());
      const next = Option.getOrThrow(yield* apps.currentConnectionRevision(entry));
      expect(next.revision).not.toBe(first.revision);
      expect(yield* apps.withCurrentConnection(entry, first, unexpected)).toEqual(Option.none());
      yield* setCatalog({ alphaAccount: null });
      expect(yield* apps.withCurrentConnection(entry, next, unexpected)).toEqual(Option.none());
      expect(yield* apps.currentConnectionRevision(sibling)).toEqual(Option.some(other));
    }),
  ),
);

it.live(
  "routes two synthetic workspaces with a same-named app without ambiguity or cross-talk",
  () =>
    withTwoSyntheticWorkspaces(({ alpha, beta, alphaKey, betaKey, apps, tool }) =>
      Effect.gen(function* () {
        // Bare same-named app is rejected as ambiguous instead of guessing either workspace.
        expect((yield* tool("agent_native_app_tools", { app: "notes" })).isError).toBe(true);
        expect(
          (yield* tool("agent_native_app_call", { app: "notes", tool: "epoch-1-only" })).isError,
        ).toBe(true);

        // Qualified routing reaches only the addressed workspace.
        expect(listedTools(yield* tool("agent_native_app_tools", { app: alphaKey }))).toEqual([
          "epoch-1-only",
        ]);
        expect(listedTools(yield* tool("agent_native_app_tools", { app: betaKey }))).toEqual([
          "epoch-1-only",
        ]);
        const alphaCall = yield* tool("agent_native_app_call", {
          app: alphaKey,
          tool: "epoch-1-only",
        });
        const betaCall = yield* tool("agent_native_app_call", {
          app: betaKey,
          tool: "epoch-1-only",
        });
        expect(alphaCall.structuredContent).toMatchObject({
          status: "ok",
          structured: { scope: "alpha-notes", epoch: 1 },
        });
        expect(betaCall.structuredContent).toMatchObject({
          status: "ok",
          structured: { scope: "beta-notes", epoch: 1 },
        });
        expect(alpha.calls).toBe(1);
        expect(beta.calls).toBe(1);

        // Intent routing distinguishes workspaces when named and never guesses on bare "notes".
        expect(
          yield* apps.routeIntent({
            threadId: ThreadId.make("thread-loopback"),
            message: "list notes in Alpha Synthetic",
          }),
        ).toMatchObject({ status: "ok", app: alphaKey });
        expect(
          yield* apps.routeIntent({
            threadId: ThreadId.make("thread-loopback"),
            message: "list notes in Beta Synthetic",
          }),
        ).toMatchObject({ status: "ok", app: betaKey });
        expect(
          yield* apps.routeIntent({
            threadId: ThreadId.make("thread-loopback"),
            message: "list notes",
          }),
        ).toMatchObject({ status: "not_configured" });
      }),
    ),
);

it.live(
  "switches signed workspace account while the old token stays valid (HTTP 200), drops stale approvals/context, and leaves the sibling workspace untouched",
  () =>
    withTwoSyntheticWorkspaces(
      ({ alpha, beta, alphaKey, betaKey, apps, setCatalog, tool, signedIn }) =>
        Effect.gen(function* () {
          alpha.keepOldTokensValid = true;
          alpha.writable = true;
          beta.keepOldTokensValid = true;

          // Warm both workspaces under their initial accounts.
          expect(listedTools(yield* tool("agent_native_app_tools", { app: alphaKey }))).toEqual([
            "epoch-1-only",
            "create-note",
            "rename-notebook",
          ]);
          expect(listedTools(yield* tool("agent_native_app_tools", { app: betaKey }))).toEqual([
            "epoch-1-only",
          ]);
          const alphaEntry = apps.find(alphaKey)!;
          yield* apps.rememberPaneContext(alphaEntry, { accountEmail: "alpha1@synthetic.test" });
          expect(yield* apps.runtimeContext("thread-loopback")).toContain("alpha1@synthetic.test");

          // Create a pending destructive write approval under Alpha account 1.
          const writeArgs = {
            app: alphaKey,
            tool: "rename-notebook",
            arguments: { title: "secret" },
          };
          expect((yield* tool("agent_native_app_call", writeArgs)).structuredContent).toMatchObject(
            {
              status: "error",
            },
          );
          expect((yield* tool("agent_native_app_call", writeArgs)).structuredContent).toMatchObject(
            {
              status: "needs_approval",
            },
          );
          const threadId = ThreadId.make("thread-loopback");
          const environment = "environment-loopback";
          const [oldApproval] = yield* apps.listActionApprovals({ threadId }, environment);
          expect(oldApproval).toBeDefined();

          // Start a delayed HTTP 200 read under Alpha account 1 before the account switch.
          let releaseOldCall!: () => void;
          alpha.callGate = new Promise<void>((resolve) => (releaseOldCall = resolve));
          const delayedOldRead = yield* Effect.forkChild(
            tool("agent_native_app_call", { app: alphaKey, tool: "epoch-1-only" }),
          );
          yield* Effect.promise(() => alpha.until(() => alpha.calls === 1));

          // Switch Alpha's signed-in account to epoch 2 WITHOUT disconnecting Alpha, while token-1 STILL returns HTTP 200.
          alpha.epoch = 2;
          yield* setCatalog({ alphaAccount: "acct-alpha-2", betaAccount: "acct-beta-1" });

          // Alpha drops old credential, old write approvals, and old pane context; Beta stays connected.
          expect(signedIn(alphaKey)).toBe(false);
          expect(signedIn(betaKey)).toBe(true);
          expect(yield* apps.listActionApprovals({ threadId }, environment)).toEqual([]);
          expect(yield* apps.runtimeContext("thread-loopback")).not.toContain(
            "alpha1@synthetic.test",
          );
          expect(
            (yield* apps
              .decideActionApproval(
                {
                  threadId,
                  id: oldApproval!.id,
                  app: alphaKey,
                  tool: "rename-notebook",
                  arguments: { title: "secret" },
                  decision: "approve",
                },
                environment,
              )
              .pipe(Effect.flip)).reason,
          ).toBe("not_found");

          // Releasing the delayed HTTP 200 from Account 1 after the switch must fail and never leak stale data.
          alpha.callGate = Promise.resolve();
          releaseOldCall();
          expect((yield* Fiber.join(delayedOldRead)).isError).toBe(true);

          // Next Alpha listing and call re-authorize as Account 2 (Bearer token-2) and see epoch-2 tools.
          expect(listedTools(yield* tool("agent_native_app_tools", { app: alphaKey }))).toEqual([
            "epoch-2-only",
            "create-note",
            "rename-notebook",
          ]);
          expect(signedIn(alphaKey)).toBe(true);
          const newRead = yield* tool("agent_native_app_call", {
            app: alphaKey,
            tool: "epoch-2-only",
          });
          expect(newRead.structuredContent).toMatchObject({
            status: "ok",
            structured: { scope: "alpha-notes", epoch: 2 },
          });
          expect(alpha.seenTokens).toEqual(["Bearer token-1", "Bearer token-2"]);

          // Beta was never disconnected, re-listed, or re-authorized.
          expect(beta.deviceStarts).toBe(0);
          expect(beta.listings).toHaveLength(1);
          expect(
            (yield* tool("agent_native_app_call", { app: betaKey, tool: "epoch-1-only" }))
              .structuredContent,
          ).toMatchObject({
            status: "ok",
            structured: { scope: "beta-notes", epoch: 1 },
          });
        }),
    ),
);

it.live(
  "discards delayed device/start and device/poll approvals arriving after a signed account switch",
  () =>
    withTwoSyntheticWorkspaces(({ alpha, alphaKey, apps, setCatalog, signedIn }) =>
      Effect.gen(function* () {
        alpha.keepOldTokensValid = true;
        secrets.delete(secretName(alphaKey));

        // 1) Delayed device/start straddling an account switch must not seed pending or approve old token.
        let releaseStart!: () => void;
        alpha.deviceStartGate = new Promise<void>((resolve) => (releaseStart = resolve));
        const entry = apps.find(alphaKey)!;
        const staleStart = yield* Effect.forkChild(apps.connect(entry, () => Effect.succeed(true)));
        yield* Effect.promise(() => alpha.until(() => alpha.deviceStarts === 1));

        alpha.epoch = 2;
        yield* setCatalog({ alphaAccount: "acct-alpha-2", betaAccount: "acct-beta-1" });
        alpha.approved.add("device-1");
        alpha.deviceStartGate = Promise.resolve();
        releaseStart();

        const startOutcome = yield* Fiber.join(staleStart).pipe(Effect.result);
        expect(startOutcome._tag === "Failure" || startOutcome.success.status !== "connected").toBe(
          true,
        );
        expect(signedIn(alphaKey)).toBe(false);

        // 2) Delayed device/poll approval for epoch 2 arriving after switch to epoch 3 must not overwrite epoch 3.
        let releasePoll!: () => void;
        alpha.devicePollGate = new Promise<void>((resolve) => (releasePoll = resolve));
        const stalePoll = yield* Effect.forkChild(apps.connect(entry, () => Effect.succeed(true)));
        yield* Effect.promise(() => alpha.until(() => alpha.devicePolls === 1));

        alpha.epoch = 3;
        yield* setCatalog({ alphaAccount: "acct-alpha-3", betaAccount: "acct-beta-1" });
        alpha.approved.add("device-2");
        alpha.devicePollGate = Promise.resolve();
        releasePoll();

        const pollOutcome = yield* Fiber.join(stalePoll).pipe(Effect.result);
        expect(pollOutcome._tag === "Failure" || pollOutcome.success.status !== "connected").toBe(
          true,
        );
        expect(signedIn(alphaKey)).toBe(false);
      }),
    ),
);

it.live(
  "preserves both synthetic workspaces across offline reopen, detects post-reopen account switch, and isolates revocation",
  () =>
    withTwoSyntheticWorkspaces(
      ({
        alpha,
        beta,
        alphaOrigin,
        betaOrigin,
        alphaId,
        betaId,
        alphaKey,
        betaKey,
        tool,
        signedIn,
      }) =>
        Effect.gen(function* () {
          // Verify both work online before shutdown.
          expect(listedTools(yield* tool("agent_native_app_tools", { app: alphaKey }))).toEqual([
            "epoch-1-only",
          ]);
          expect(listedTools(yield* tool("agent_native_app_tools", { app: betaKey }))).toEqual([
            "epoch-1-only",
          ]);

          // Simulate going offline + fresh server process reopen with persisted secret store.
          alpha.offline = true;
          beta.offline = true;

          yield* Effect.gen(function* () {
            const reopenedApps = yield* AgentNativeApps.AgentNativeApps;
            // Offline desktop pushes catalog without knowing live session account (`account: undefined`).
            yield* reopenedApps.setCatalog({
              apps: [],
              workspaces: [
                {
                  origin: alphaOrigin,
                  workspaceId: alphaId,
                  displayName: "Alpha Synthetic",
                  apps: [{ path: "/notes", name: "Notes" }],
                },
                {
                  origin: betaOrigin,
                  workspaceId: betaId,
                  displayName: "Beta Synthetic",
                  apps: [{ path: "/notes", name: "Notes" }],
                },
              ],
            });
            expect(signedIn(alphaKey)).toBe(true);
            expect(signedIn(betaKey)).toBe(true);

            // Offline calls fail cleanly without dropping stored credentials or starting device auth.
            const offlineCall = yield* tool("agent_native_app_call", {
              app: alphaKey,
              tool: "epoch-1-only",
            });
            expect(offlineCall.isError).toBe(true);
            expect(signedIn(alphaKey)).toBe(true);
            expect(alpha.deviceStarts).toBe(0);

            // Come back online: both workspaces work immediately with zero re-approval.
            alpha.offline = false;
            beta.offline = false;
            expect(
              (yield* tool("agent_native_app_call", { app: alphaKey, tool: "epoch-1-only" }))
                .structuredContent,
            ).toMatchObject({ status: "ok", structured: { scope: "alpha-notes", epoch: 1 } });
            expect(
              (yield* tool("agent_native_app_call", { app: betaKey, tool: "epoch-1-only" }))
                .structuredContent,
            ).toMatchObject({ status: "ok", structured: { scope: "beta-notes", epoch: 1 } });
            expect(alpha.deviceStarts).toBe(0);
            expect(beta.deviceStarts).toBe(0);

            // Persisted account key survives offline reopen: switching Alpha while token-1 stays valid still invalidates Alpha.
            alpha.keepOldTokensValid = true;
            alpha.epoch = 2;
            yield* reopenedApps.setCatalog({
              apps: [],
              workspaces: [
                {
                  origin: alphaOrigin,
                  workspaceId: alphaId,
                  displayName: "Alpha Synthetic",
                  account: "acct-alpha-2",
                  apps: [{ path: "/notes", name: "Notes" }],
                },
                {
                  origin: betaOrigin,
                  workspaceId: betaId,
                  displayName: "Beta Synthetic",
                  account: "acct-beta-1",
                  apps: [{ path: "/notes", name: "Notes" }],
                },
              ],
            });
            expect(signedIn(alphaKey)).toBe(false);
            expect(signedIn(betaKey)).toBe(true);
            expect(listedTools(yield* tool("agent_native_app_tools", { app: alphaKey }))).toEqual([
              "epoch-2-only",
            ]);

            // Revoking Alpha via 401 drops only Alpha; Beta keeps working untouched.
            alpha.keepOldTokensValid = false;
            alpha.epoch = 3;
            expect(
              (yield* tool("agent_native_app_call", { app: alphaKey, tool: "epoch-2-only" }))
                .isError,
            ).toBe(true);
            expect(signedIn(alphaKey)).toBe(false);
            expect(signedIn(betaKey)).toBe(true);
            expect(
              (yield* tool("agent_native_app_call", { app: betaKey, tool: "epoch-1-only" }))
                .structuredContent,
            ).toMatchObject({ status: "ok", structured: { scope: "beta-notes", epoch: 1 } });
          }).pipe(Effect.provide(Layer.fresh(harness)));
        }),
    ),
);

it.live(
  "forgets Labs credentials on explicit sign-out or account switch while keeping connected workspaces intact",
  () =>
    withTwoSyntheticWorkspaces(({ beta, betaKey, apps, setCatalog, tool, signedIn }) =>
      Effect.gen(function* () {
        const mailKey = "mail";
        const dispatchKey = "dispatch";
        secrets.set(
          secretName(mailKey),
          new TextEncoder().encode(
            JSON.stringify({
              mcpUrl: "https://labs.agent-native.com/mail-2/mcp",
              headers: { Authorization: "Bearer labs-token-1" },
            }),
          ),
        );
        secrets.set(
          secretName(dispatchKey),
          new TextEncoder().encode(
            JSON.stringify({
              mcpUrl: "https://labs.agent-native.com/dispatch/mcp",
              headers: { Authorization: "Bearer labs-dispatch-1" },
            }),
          ),
        );
        yield* setCatalog({ labsAccount: "acct-labs-1", betaAccount: "acct-beta-1" });
        expect(signedIn(mailKey)).toBe(true);
        expect(signedIn(dispatchKey)).toBe(true);
        expect(signedIn(betaKey)).toBe(true);

        // Switching Labs account drops Labs app + Dispatch credentials without touching connected workspaces.
        yield* setCatalog({ labsAccount: "acct-labs-2", betaAccount: "acct-beta-1" });
        expect(signedIn(mailKey)).toBe(false);
        expect(signedIn(dispatchKey)).toBe(false);
        expect(signedIn(betaKey)).toBe(true);

        // Re-seed Labs and verify explicit sign-out (`account: null`) via Labs-only catalog update drops Labs only.
        secrets.set(
          secretName(mailKey),
          new TextEncoder().encode(
            JSON.stringify({
              mcpUrl: "https://labs.agent-native.com/mail-2/mcp",
              headers: { Authorization: "Bearer labs-token-2" },
            }),
          ),
        );
        secrets.set(
          secretName(dispatchKey),
          new TextEncoder().encode(
            JSON.stringify({
              mcpUrl: "https://labs.agent-native.com/dispatch/mcp",
              headers: { Authorization: "Bearer labs-dispatch-2" },
            }),
          ),
        );
        yield* apps.setCatalog({ apps: [], account: null });
        expect(signedIn(mailKey)).toBe(false);
        expect(signedIn(dispatchKey)).toBe(false);

        // A repeated signed-out push is not another switch: a later approval survives it.
        secrets.set(
          secretName(dispatchKey),
          new TextEncoder().encode(
            JSON.stringify({
              mcpUrl: "https://labs.agent-native.com/dispatch/mcp",
              headers: { Authorization: "Bearer labs-dispatch-3" },
            }),
          ),
        );
        yield* apps.setCatalog({ apps: [], account: null });
        expect(signedIn(dispatchKey)).toBe(true);
        expect(signedIn(betaKey)).toBe(true);
        expect(beta.deviceStarts).toBe(0);
        expect(
          (yield* tool("agent_native_app_call", { app: betaKey, tool: "epoch-1-only" }))
            .structuredContent,
        ).toMatchObject({ status: "ok", structured: { scope: "beta-notes", epoch: 1 } });
      }),
    ),
);

it.live(
  "drops stale tool-search matches and delayed pane context writes when an account switches mid-search",
  () =>
    withTwoSyntheticWorkspaces(({ alpha, beta, alphaKey, betaKey, apps, setCatalog, tool }) =>
      Effect.gen(function* () {
        alpha.keepOldTokensValid = true;
        alpha.writable = true;
        const alphaEntry = apps.find(alphaKey)!;
        const oldConnection = Option.getOrThrow(yield* apps.storedConnection(alphaEntry));

        // Hold Beta's listing so Alpha finishes searching under epoch 1, then switches to epoch 2 before search completes.
        let releaseBeta!: () => void;
        beta.listingGate = new Promise<void>((resolve) => (releaseBeta = resolve));
        const search = yield* Effect.forkChild(
          tool("agent_native_tool_search", { query: "create note" }),
        );
        yield* Effect.promise(() => alpha.until(() => alpha.listings.length === 1));
        yield* Effect.promise(() => beta.until(() => beta.listings.length === 1));

        alpha.epoch = 2;
        yield* setCatalog({ alphaAccount: "acct-alpha-2", betaAccount: "acct-beta-1" });
        // A delayed pane context write carrying the old connection must be ignored after switch.
        yield* apps.rememberPaneContext(
          alphaEntry,
          { accountEmail: "stale@synthetic.test" },
          oldConnection,
        );
        expect(yield* apps.runtimeContext("thread-loopback")).not.toContain("stale@synthetic.test");

        beta.listingGate = Promise.resolve();
        releaseBeta();
        const searchResult = yield* Fiber.join(search);
        const results =
          (
            searchResult.structuredContent as
              | { results?: ReadonlyArray<{ app: string; name: string }> }
              | undefined
          )?.results ?? [];
        // Alpha's stale epoch-1 match must not be returned or markRead for epoch 2.
        expect(results.some((item) => item.app === alphaKey)).toBe(false);
        expect(results.some((item) => item.app === betaKey)).toBe(true);
      }),
    ),
);
