// oxlint-disable effecttsgo/global-fetch -- The synthetic pane stub approves the mocked device endpoint.
// oxlint-disable effecttsgo/global-fetch-in-effect -- The synthetic pane stub approves the mocked device endpoint.
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { connectedWorkspaceId } from "@agent-native/shell/appProfile";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import { vi } from "vite-plus/test";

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
import * as AppActionApprovalState from "./AppActionApprovalState.ts";
import * as TurnGrants from "./TurnGrants.ts";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

class SyntheticWorkspace {
  epoch = 1;
  keepOldTokensValid = true;
  writable = true;
  listingGate: Promise<void> = Promise.resolve();
  callGate: Promise<void> = Promise.resolve();
  nextCallStatus = 200;
  nextCallReturnsApproval = false;
  nextCallText: string | undefined = undefined;
  calls = 0;
  listings = 0;
  readonly seenTokens: Array<string> = [];
  readonly approved = new Set<string>();
  private readonly waiters: Array<() => void> = [];
  readonly origin: string;
  readonly label: string;
  constructor(origin: string, label: string) {
    this.origin = origin;
    this.label = label;
  }
  token = (epoch = this.epoch) => `token-${this.label}-${epoch}`;
  toolName = (epoch = this.epoch) => `${this.label}-epoch-${epoch}-read`;
  changed = () => this.waiters.splice(0).forEach((check) => check());
  until = (done: () => boolean) =>
    new Promise<void>((resolve) => {
      const check = () => (done() ? resolve() : void this.waiters.push(check));
      check();
    });

  async handle(url: string, init?: RequestInit): Promise<Response> {
    const parsed = new URL(url);
    const route = parsed.pathname;
    const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : {};
    const reply = (status: number, value: unknown) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json" },
      });

    if (route === "/notes/_agent-native/manifest.json") {
      return reply(404, {});
    }
    if (route === "/notes/mcp/connect/device/start") {
      const startedEpoch = this.epoch;
      return reply(200, {
        device_code: `device-${startedEpoch}`,
        verification_uri_complete: `${this.origin}/notes/mcp/connect`,
        interval: 1,
        expires_in: 600,
      });
    }
    if (route === "/notes/mcp/connect/device/poll") {
      const deviceCode = String(body.device_code ?? "");
      const matchedEpoch = /^device-(\d+)$/.exec(deviceCode)?.[1];
      const tokenEpoch =
        this.keepOldTokensValid && matchedEpoch ? Number(matchedEpoch) : this.epoch;
      return reply(
        200,
        this.approved.has(deviceCode)
          ? { status: "approved", token: this.token(tokenEpoch) }
          : { status: "pending" },
      );
    }
    if (route === "/notes/mcp/connect") {
      this.approved.add(`device-${this.epoch}`);
      return reply(200, {});
    }
    const headers = new Headers(init?.headers);
    const authHeader = headers.get("authorization") ?? "";
    const match = new RegExp(`^Bearer token-${this.label}-(\\d+)$`).exec(authHeader);
    const requestEpoch = match ? Number(match[1]) : undefined;
    const authorized =
      requestEpoch !== undefined &&
      (requestEpoch === this.epoch ||
        (this.keepOldTokensValid && requestEpoch >= 1 && requestEpoch <= this.epoch));
    if (!authorized) return reply(401, {});

    if (body.method === "initialize") {
      return reply(200, { jsonrpc: "2.0", id: body.id, result: { instructions: "" } });
    }
    if (body.method === "tools/list") {
      this.listings++;
      this.changed();
      await this.listingGate;
      return reply(200, {
        jsonrpc: "2.0",
        id: body.id,
        result: {
          tools: [
            {
              name: this.toolName(requestEpoch),
              description: `Read ${this.label} epoch ${requestEpoch}`,
              annotations: { readOnlyHint: true },
            },
            ...(this.writable
              ? [
                  {
                    name: "create-note",
                    description: "Create a note",
                    inputSchema: { type: "object", properties: { title: { type: "string" } } },
                  },
                  {
                    name: "rename-notebook",
                    description: "Rename a notebook destructively",
                    inputSchema: { type: "object", properties: { title: { type: "string" } } },
                    annotations: { destructiveHint: true },
                  },
                ]
              : []),
          ],
        },
      });
    }
    if (body.method === "tools/call") {
      this.calls++;
      this.seenTokens.push(authHeader);
      const status = this.nextCallStatus;
      const returnsApproval = this.nextCallReturnsApproval;
      const customText = this.nextCallText;
      this.nextCallText = undefined;
      this.nextCallReturnsApproval = false;
      this.changed();
      await this.callGate;
      if (status !== 200) return reply(status, {});
      if (returnsApproval) {
        return reply(200, {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            content: [{ type: "text", text: "Held for review" }],
            _meta: {
              "agent-native/approvalReview": {
                actionName: String(body.params?.name ?? "create-note"),
                url: `${this.origin}/notes/review/epoch-${requestEpoch}`,
              },
            },
          },
        });
      }
      return reply(200, {
        jsonrpc: "2.0",
        id: body.id,
        result: {
          content: [
            {
              type: "text",
              text: customText ?? `${this.label} result (epoch ${requestEpoch})`,
            },
          ],
          structuredContent: { scope: this.label, epoch: requestEpoch },
        },
      });
    }
    return reply(200, { jsonrpc: "2.0", id: body.id, result: {} });
  }
}

const threadId = ThreadId.make("thread-account-switch");
const environmentId = EnvironmentId.make("environment-account-switch");
const scope = {
  environmentId,
  requestNamespace: "provider-session-account-switch",
  thread: {
    threadId,
    providerSessionId: "provider-session-account-switch",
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

const secretName = (key: string) => `agent-native-app-${encodeURIComponent(key)}`;

const alphaOrigin = "https://alpha.synthetic.invalid";
const betaOrigin = "https://beta.synthetic.invalid";
const alphaId = connectedWorkspaceId(alphaOrigin);
const betaId = connectedWorkspaceId(betaOrigin);
const alphaKey = alphaId + ":notes";
const betaKey = betaId + ":notes";
const tool = (name: string, args: Record<string, unknown>) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );
const catalogFor =
  (apps: AgentNativeApps.AgentNativeApps["Service"]) =>
  (connected: boolean, account?: string | null) =>
    apps.setCatalog({
      apps: [],
      workspaces: connected
        ? [
            {
              origin: alphaOrigin,
              workspaceId: alphaId,
              displayName: "Alpha",
              ...(account === undefined ? {} : { account }),
              apps: [{ path: "/notes", name: "Notes" }],
            },
          ]
        : [],
    });
function seed(secrets: Map<string, Uint8Array>, workspace: SyntheticWorkspace) {
  const key = connectedWorkspaceId(workspace.origin) + ":notes";
  secrets.set(
    secretName(key),
    new TextEncoder().encode(
      JSON.stringify({
        mcpUrl: workspace.origin + "/notes/mcp",
        headers: { Authorization: "Bearer " + workspace.token(1) },
      }),
    ),
  );
}

function buildHarness(options: {
  readonly secrets: Map<string, Uint8Array>;
  readonly onSecretSet?: (name: string, value: Uint8Array) => Promise<void>;
  readonly onSecretRemove?: (name: string) => Promise<void>;
  readonly onBrokerInvoke?: (
    request: PreviewAutomationBroker.PreviewAutomationInvokeInput,
  ) => Promise<unknown>;
}) {
  const paneLayer = Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({
    connect: () => Effect.die("unused"),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: ((request: PreviewAutomationBroker.PreviewAutomationInvokeInput) =>
      Effect.promise(async () => {
        if (options.onBrokerInvoke) return options.onBrokerInvoke(request);
        const input = request.input as {
          operation?: string;
          approvalUrl?: string;
          app: string;
          baseUrl: string;
        };
        if (input.operation === "approveDevice") {
          await fetch(input.approvalUrl!, { method: "POST" });
          return { approved: true };
        }
        if (input.operation === "liveContext") return {};
        return { app: input.app, url: input.baseUrl, title: "Notes", screen: "Notes" };
      })) as PreviewAutomationBroker.PreviewAutomationBroker["Service"]["invoke"],
  });

  return McpHttpServer.layerAgentNativeAppsToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/projects" })),
    Layer.provideMerge(AgentNativeApps.layer),
    Layer.provideMerge(AppActionApprovalState.layer),
    Layer.provideMerge(paneLayer),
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
        get: (name: string) => Effect.succeed(Option.fromNullishOr(options.secrets.get(name))),
        set: (name: string, value: Uint8Array) =>
          options.onSecretSet
            ? Effect.promise(() => options.onSecretSet!(name, value))
            : Effect.sync(() => void options.secrets.set(name, value)),
        remove: (name: string) =>
          options.onSecretRemove
            ? Effect.promise(() => options.onSecretRemove!(name))
            : Effect.sync(() => void options.secrets.delete(name)),
      }),
    ),
    Layer.provide(
      ServerSettings.layerTest({ showLabsApps: true, workspaceAppsNoApprovals: false }),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-account-switch-" })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
}

describe("workspace account switch isolation through real handlers", () => {
  it.live(
    "opens live Decks panes by either id without granting data tools or caching access",
    () => {
      const secrets = new Map<string, Uint8Array>();
      return Effect.gen(function* () {
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const input = { apps: [{ path: "/mail-2", name: "Mail" }], account: "first" };
        expect(apps.findPane("slides")).toBeUndefined();
        yield* apps.setCatalog({
          ...input,
          sessionPanePaths: ["/decks-2", "/brain-2", "/other-2", "/dispatch/../decks-2"],
        });
        for (const app of ["slides", "decks-2", "Decks"]) {
          const opened = yield* tool("agent_native_app_open", { app });
          expect(opened.isError).not.toBe(true);
          expect(opened.structuredContent).toMatchObject({
            app: "slides",
            url: "https://labs.agent-native.com/decks-2",
          });
          expect(apps.find(app)).toBeUndefined();
        }
        expect(apps.list().map((app) => app.app)).toEqual(["mail"]);
        expect(apps.findPane("brain")?.app).toBe("brain");
        expect(apps.findPane("analytics")).toBeUndefined();
        expect(apps.findPane("other")).toBeUndefined();
        const stored = new TextDecoder().decode(secrets.get("agent-native-desktop-catalog"));
        expect(stored).toContain("/mail-2");
        expect(stored).not.toContain("decks-2");
        expect(stored).not.toContain("brain-2");
        yield* apps.setCatalog({ ...input, account: null });
        expect((yield* tool("agent_native_app_open", { app: "slides" })).isError).toBe(true);
        expect(apps.findPane("brain")).toBeUndefined();
        yield* apps.setCatalog({ ...input, account: "second" });
        expect(apps.findPane("decks-2")).toBeUndefined();
      }).pipe(Effect.provide(buildHarness({ secrets })), Effect.scoped);
    },
  );

  it.live(
    "isolates pending old read and tool approvals across disconnect, delayed completion, and new-account actions",
    () =>
      Effect.gen(function* () {
        const secrets = new Map<string, Uint8Array>();
        const alpha = new SyntheticWorkspace(alphaOrigin, "alpha");

        using _fetch = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation((input, init) => alpha.handle(String(input), init));

        const layer = buildHarness({ secrets });
        yield* Effect.gen(function* () {
          const apps = yield* AgentNativeApps.AgentNativeApps;
          const approvalState = yield* AppActionApprovalState.AppActionApprovalState;
          const setCatalog = catalogFor(apps);

          yield* setCatalog(true, "acct-alpha-1");
          seed(secrets, alpha);

          // Pending desktop approval + in-flight approved write returning delayed app_review
          const writePendingArgs = {
            app: alphaKey,
            tool: "rename-notebook",
            arguments: { title: "acct1-pending" },
          };
          expect(
            (yield* tool("agent_native_app_call", writePendingArgs)).structuredContent,
          ).toMatchObject({ status: "error" });
          expect(
            (yield* tool("agent_native_app_call", writePendingArgs)).structuredContent,
          ).toMatchObject({ status: "needs_approval" });
          const [oldPending] = yield* apps.listActionApprovals({ threadId }, environmentId);
          expect(oldPending).toBeDefined();
          expect(approvalState.get(threadId)).toHaveLength(1);

          const writeInFlightArgs = {
            app: alphaKey,
            tool: "rename-notebook",
            arguments: { title: "acct1-inflight" },
          };
          expect(
            (yield* tool("agent_native_app_call", writeInFlightArgs)).structuredContent,
          ).toMatchObject({ status: "needs_approval" });
          const approvals = yield* apps.listActionApprovals({ threadId }, environmentId);
          const oldInFlightApproval = approvals.find(
            (a) =>
              a.kind === "desktop_action" &&
              (a.arguments as { title?: string }).title === "acct1-inflight",
          )!;
          yield* apps.decideActionApproval(
            {
              threadId,
              id: oldInFlightApproval.id,
              app: alphaKey,
              tool: "rename-notebook",
              arguments: { title: "acct1-inflight" },
              decision: "approve",
            },
            environmentId,
          );

          // Start delayed old read (HTTP 200) and delayed in-flight write (returns app_review)
          const oldGate = deferred();
          alpha.callGate = oldGate.promise;
          const delayedOldRead = yield* Effect.forkChild(
            tool("agent_native_app_call", { app: alphaKey, tool: alpha.toolName(1) }),
          );
          yield* Effect.promise(() => alpha.until(() => alpha.calls === 1));

          alpha.nextCallReturnsApproval = true;
          const delayedOldWrite = yield* Effect.forkChild(
            tool("agent_native_app_call", writeInFlightArgs),
          );
          yield* Effect.promise(() => alpha.until(() => alpha.calls === 2));

          // Disconnect clears secrets, approvals, and UI approval overlay
          yield* setCatalog(false);
          expect(secrets.has(secretName(alphaKey))).toBe(false);
          expect(yield* apps.listActionApprovals({ threadId }, environmentId)).toEqual([]);
          expect(approvalState.get(threadId)).toEqual([]);

          // Reconnect under Account 2 and start ordinary new-account flow
          alpha.epoch = 2;
          alpha.callGate = Promise.resolve();
          yield* setCatalog(true, "acct-alpha-2");

          const acct2Write = {
            app: alphaKey,
            tool: "rename-notebook",
            arguments: { title: "acct2-fresh" },
          };
          expect(
            (yield* tool("agent_native_app_call", acct2Write)).structuredContent,
          ).toMatchObject({ status: "error" });
          expect(
            (yield* tool("agent_native_app_call", acct2Write)).structuredContent,
          ).toMatchObject({ status: "needs_approval" });
          const [acct2Approval] = yield* apps.listActionApprovals({ threadId }, environmentId);
          expect(acct2Approval).toBeDefined();

          // Late Account 1 completions and late approval decisions fail without affecting Account 2
          oldGate.resolve();
          expect((yield* Fiber.join(delayedOldRead)).isError).toBe(true);
          expect((yield* Fiber.join(delayedOldWrite)).isError).toBe(true);
          expect(
            (yield* apps
              .decideActionApproval(
                {
                  threadId,
                  id: oldPending!.id,
                  app: alphaKey,
                  tool: "rename-notebook",
                  arguments: { title: "acct1-pending" },
                  decision: "approve",
                },
                environmentId,
              )
              .pipe(Effect.flip)).reason,
          ).toBe("not_found");

          // Ordinary Account 2 read and approved write succeed under token-alpha-2
          const acct2Read = yield* tool("agent_native_app_call", {
            app: alphaKey,
            tool: alpha.toolName(2),
          });
          expect(acct2Read.structuredContent).toMatchObject({
            status: "ok",
            structured: { scope: "alpha", epoch: 2 },
          });

          yield* apps.decideActionApproval(
            {
              threadId,
              id: acct2Approval!.id,
              app: alphaKey,
              tool: "rename-notebook",
              arguments: { title: "acct2-fresh" },
              decision: "approve",
            },
            environmentId,
          );
          const acct2WriteResult = yield* tool("agent_native_app_call", acct2Write);
          expect(acct2WriteResult.structuredContent).toMatchObject({
            status: "ok",
            structured: { scope: "alpha", epoch: 2 },
          });
          expect(alpha.seenTokens.slice(-2)).toEqual([
            "Bearer token-alpha-2",
            "Bearer token-alpha-2",
          ]);
        }).pipe(Effect.provide(layer), Effect.scoped);
      }),
  );

  it.live(
    "drops delayed livePaneContext from an old read across disconnect/reconnect and preserves fresh Account 2 pane state",
    () =>
      Effect.gen(function* () {
        const secrets = new Map<string, Uint8Array>();
        const alpha = new SyntheticWorkspace(alphaOrigin, "alpha");

        using _fetch = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation((input, init) => alpha.handle(String(input), init));

        const liveStarted = deferred();
        const releaseLive = deferred();
        let liveCalls = 0;

        const layer = buildHarness({
          secrets,
          onBrokerInvoke: async (request) => {
            const input = request.input as {
              operation?: string;
              approvalUrl?: string;
              app: string;
              baseUrl: string;
            };
            if (input.operation === "approveDevice") {
              await fetch(input.approvalUrl!, { method: "POST" });
              return { approved: true };
            }
            if (input.operation === "liveContext") {
              liveCalls++;
              if (liveCalls === 1) {
                liveStarted.resolve();
                await releaseLive.promise;
                return {
                  view: {
                    appId: alphaKey,
                    url: `${alphaOrigin}/notes/acct1-private-secret`,
                    title: "Acct 1 Private",
                    selection: "data-thread-id=acct1-msg",
                  },
                };
              }
              return {
                view: {
                  appId: alphaKey,
                  url: `${alphaOrigin}/notes/acct2-current`,
                  title: "Acct 2 Current",
                  selection: "",
                },
              };
            }
            return { app: input.app, url: input.baseUrl, title: "Notes", screen: "Notes" };
          },
        });

        yield* Effect.gen(function* () {
          const apps = yield* AgentNativeApps.AgentNativeApps;
          const setCatalog = catalogFor(apps);

          yield* setCatalog(true, "acct-alpha-1");
          seed(secrets, alpha);

          const oldRead = yield* Effect.forkChild(
            tool("agent_native_app_call", { app: alphaKey, tool: alpha.toolName(1) }),
          );
          yield* Effect.promise(() => liveStarted.promise);

          yield* setCatalog(false);
          alpha.epoch = 2;
          yield* setCatalog(true, "acct-alpha-2");

          releaseLive.resolve();
          expect((yield* Fiber.join(oldRead)).isError).toBe(true);
          expect(yield* apps.runtimeContext(threadId)).not.toContain("acct1-private-secret");

          // Ordinary Account 2 read records Account 2's pane view cleanly
          const newRead = yield* tool("agent_native_app_call", {
            app: alphaKey,
            tool: alpha.toolName(2),
          });
          expect(newRead.structuredContent).toMatchObject({
            status: "ok",
            paneContext: { appId: alphaKey, url: `${alphaOrigin}/notes/acct2-current` },
          });
          const guideAfter = yield* apps.runtimeContext(threadId);
          expect(guideAfter).not.toContain("acct2-current");
          expect(guideAfter).not.toContain("acct1-private-secret");
        }).pipe(Effect.provide(layer), Effect.scoped);
      }),
  );

  it.live(
    "aborts post-call followRead/liveAfter when an account switches after Account 1's RPC returns",
    () =>
      Effect.gen(function* () {
        const secrets = new Map<string, Uint8Array>();
        const alpha = new SyntheticWorkspace(alphaOrigin, "alpha");

        using _fetch = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation((input, init) => alpha.handle(String(input), init));

        const liveAfterStarted = deferred();
        const releaseLiveAfter = deferred();
        let liveCalls = 0;
        const paneOpsAfterSwitch: Array<unknown> = [];
        let switched = false;

        const layer = buildHarness({
          secrets,
          onBrokerInvoke: async (request) => {
            const input = request.input as {
              operation?: string;
              approvalUrl?: string;
              app: string;
              baseUrl: string;
            };
            if (input.operation === "approveDevice") {
              await fetch(input.approvalUrl!, { method: "POST" });
              return { approved: true };
            }
            if (input.operation === "liveContext") {
              liveCalls++;
              if (liveCalls === 2) {
                liveAfterStarted.resolve();
                await releaseLiveAfter.promise;
                return {
                  view: {
                    appId: alphaKey,
                    url: `${alphaOrigin}/notes/acct1-after-secret`,
                    title: "Acct 1 After",
                    selection: "",
                  },
                };
              }
              return {};
            }
            if (switched) paneOpsAfterSwitch.push(input);
            return { app: input.app, url: input.baseUrl, title: "Notes", screen: "Notes" };
          },
        });

        yield* Effect.gen(function* () {
          const apps = yield* AgentNativeApps.AgentNativeApps;
          const setCatalog = catalogFor(apps);

          yield* setCatalog(true, "acct-alpha-1");
          seed(secrets, alpha);

          alpha.nextCallText = `Found note at ${alphaOrigin}/notes/secret-doc`;
          const oldRead = yield* Effect.forkChild(
            tool("agent_native_app_call", { app: alphaKey, tool: alpha.toolName(1) }),
          );
          yield* Effect.promise(() => liveAfterStarted.promise);

          alpha.epoch = 2;
          switched = true;
          yield* setCatalog(true, "acct-alpha-2");

          releaseLiveAfter.resolve();
          const oldResult = yield* Fiber.join(oldRead);
          expect(oldResult.isError).toBe(true);
          expect(paneOpsAfterSwitch).toEqual([]);
          expect(yield* apps.runtimeContext(threadId)).not.toContain("acct1-after-secret");

          // Ordinary Account 2 read still follows its own link cleanly
          alpha.nextCallText = `Found note at ${alphaOrigin}/notes/acct2-doc`;
          const newRead = yield* tool("agent_native_app_call", {
            app: alphaKey,
            tool: alpha.toolName(2),
          });
          expect(newRead.structuredContent).toMatchObject({ status: "ok" });
          expect(paneOpsAfterSwitch).toContainEqual(
            expect.objectContaining({ app: alphaKey, follow: true, path: "/acct2-doc" }),
          );
        }).pipe(Effect.provide(layer), Effect.scoped);
      }),
  );

  it.live(
    "ignores delayed agent_native_app_open pane context from Account 1 while storing fresh Account 2 context",
    () =>
      Effect.gen(function* () {
        const secrets = new Map<string, Uint8Array>();
        const alpha = new SyntheticWorkspace(alphaOrigin, "alpha");

        using _fetch = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation((input, init) => alpha.handle(String(input), init));

        const openStarted = deferred();
        const releaseOpen = deferred();
        let openCalls = 0;

        const layer = buildHarness({
          secrets,
          onBrokerInvoke: async (request) => {
            const input = request.input as {
              operation?: string;
              approvalUrl?: string;
              app: string;
              baseUrl: string;
            };
            if (input.operation === "approveDevice") {
              await fetch(input.approvalUrl!, { method: "POST" });
              return { approved: true };
            }
            if (input.operation === "liveContext") return {};
            openCalls++;
            if (openCalls === 1) {
              openStarted.resolve();
              await releaseOpen.promise;
              return {
                app: input.app,
                url: input.baseUrl,
                title: "Notes",
                screen: "Notes",
                context: { accountEmail: "alpha1-leaked@synthetic.test" },
              };
            }
            return {
              app: input.app,
              url: input.baseUrl,
              title: "Notes",
              screen: "Notes",
              context: { accountEmail: "alpha2-current@synthetic.test" },
            };
          },
        });

        yield* Effect.gen(function* () {
          const apps = yield* AgentNativeApps.AgentNativeApps;
          const setCatalog = catalogFor(apps);

          yield* setCatalog(true, "acct-alpha-1");
          seed(secrets, alpha);

          const openCall = yield* Effect.forkChild(
            tool("agent_native_app_open", { app: alphaKey, path: "/notes" }),
          );
          yield* Effect.promise(() => openStarted.promise);

          alpha.epoch = 2;
          yield* setCatalog(true, "acct-alpha-2");
          yield* tool("agent_native_app_tools", { app: alphaKey });

          releaseOpen.resolve();
          expect((yield* Fiber.join(openCall)).isError).toBe(true);

          const guideBeforeNewOpen = yield* apps.runtimeContext(threadId);
          expect(guideBeforeNewOpen).not.toContain("alpha1-leaked@synthetic.test");

          // Ordinary Account 2 open stores Account 2's context cleanly
          yield* tool("agent_native_app_open", { app: alphaKey, path: "/notes" });
          const guideAfterNewOpen = yield* apps.runtimeContext(threadId);
          expect(guideAfterNewOpen).toContain("alpha2-current@synthetic.test");
          expect(guideAfterNewOpen).not.toContain("alpha1-leaked@synthetic.test");
        }).pipe(Effect.provide(layer), Effect.scoped);
      }),
  );

  it.live(
    "reconciles racing changeConnection secret-store writes so a delayed Account 1 write never wipes Account 2 or skips approval refresh",
    () =>
      Effect.gen(function* () {
        const secrets = new Map<string, Uint8Array>();
        const alpha = new SyntheticWorkspace(alphaOrigin, "alpha");

        using _fetch = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation((input, init) => alpha.handle(String(input), init));

        const acct1SetStarted = deferred();
        const releaseAcct1Set = deferred();

        const layer = buildHarness({
          secrets,
          onSecretSet: async (name, value) => {
            const decoded = new TextDecoder().decode(value);
            if (name === secretName(alphaKey) && decoded.includes("token-alpha-1")) {
              acct1SetStarted.resolve();
              await releaseAcct1Set.promise;
            }
            secrets.set(name, value);
          },
        });

        yield* Effect.gen(function* () {
          const apps = yield* AgentNativeApps.AgentNativeApps;
          const approvalState = yield* AppActionApprovalState.AppActionApprovalState;
          const setCatalog = catalogFor(apps);

          yield* setCatalog(true, "acct-alpha-1");
          const entry = apps.find(alphaKey)!;

          // Seed a pending approval under Account 1 before the racing store.set starts
          seed(secrets, alpha);
          const writeArgs = {
            app: alphaKey,
            tool: "rename-notebook",
            arguments: { title: "race" },
          };
          yield* tool("agent_native_app_call", writeArgs);
          expect((yield* tool("agent_native_app_call", writeArgs)).structuredContent).toMatchObject(
            { status: "needs_approval" },
          );
          expect(approvalState.get(threadId)).toHaveLength(1);
          secrets.delete(secretName(alphaKey));

          const acct1Connect = yield* Effect.forkChild(
            apps.connect(entry, (url) =>
              Effect.promise(async () => {
                await fetch(url, { method: "POST" });
                return true;
              }),
            ),
          );
          yield* Effect.promise(() => acct1SetStarted.promise);

          // Disconnect, switch to Account 2, and complete Account 2 connect while Account 1 store.set is stalled
          yield* setCatalog(false);
          alpha.epoch = 2;
          yield* setCatalog(true, "acct-alpha-2");
          const acct2Outcome = yield* apps.connect(apps.find(alphaKey)!, (url) =>
            Effect.promise(async () => {
              await fetch(url, { method: "POST" });
              return true;
            }),
          );
          expect(acct2Outcome.status).toBe("connected");

          const revision = yield* apps.currentConnectionRevision(apps.find(alphaKey)!);
          expect(Option.isSome(revision)).toBe(true);
          // Releasing Account 1's stalled write must reconcile back to Account 2's credential
          // and refresh AppActionApprovalState so no stale approval remains in the UI overlay
          releaseAcct1Set.resolve();
          expect((yield* Effect.result(Fiber.join(acct1Connect)))._tag).toBe("Failure");
          expect(yield* apps.currentConnectionRevision(apps.find(alphaKey)!)).toEqual(revision);

          expect(approvalState.get(threadId)).toEqual([]);
          const current = yield* apps.storedConnection(apps.find(alphaKey)!);
          expect(Option.isSome(current)).toBe(true);
          expect(Option.getOrUndefined(current)?.headers.Authorization).toBe(
            "Bearer token-alpha-2",
          );
        }).pipe(Effect.provide(layer), Effect.scoped);
      }),
  );

  it.live("drops tool search results after reconnect with identical headers", () =>
    Effect.gen(function* () {
      const secrets = new Map<string, Uint8Array>();
      const alpha = new SyntheticWorkspace(alphaOrigin, "alpha");
      const beta = new SyntheticWorkspace(betaOrigin, "beta");

      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const url = String(input);
        return url.startsWith(alphaOrigin) ? alpha.handle(url, init) : beta.handle(url, init);
      });

      const layer = buildHarness({ secrets });
      yield* Effect.gen(function* () {
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const setCatalog = (includeAlpha: boolean, alphaAccount = "acct-alpha-1") =>
          apps.setCatalog({
            apps: [],
            workspaces: [
              ...(includeAlpha
                ? [
                    {
                      origin: alphaOrigin,
                      workspaceId: alphaId,
                      displayName: "Alpha",
                      account: alphaAccount,
                      apps: [{ path: "/notes", name: "Notes" }],
                    },
                  ]
                : []),
              {
                origin: betaOrigin,
                workspaceId: betaId,
                displayName: "Beta",
                account: "acct-beta-1",
                apps: [{ path: "/notes", name: "Notes" }],
              },
            ],
          });

        yield* setCatalog(true);
        seed(secrets, alpha);
        seed(secrets, beta);

        const alphaEntry = apps.find(alphaKey)!;
        const connection = Option.getOrThrow(yield* apps.storedConnection(alphaEntry));
        yield* apps.manifest(alphaEntry);
        yield* apps.describe(alphaEntry, connection);
        const betaGate1 = deferred();
        beta.listingGate = betaGate1.promise;
        const search = yield* Effect.forkChild(
          tool("agent_native_tool_search", { query: "create note" }),
        );
        yield* Effect.promise(() => beta.until(() => beta.listings === 1));
        expect(apps.lastTools(apps.find(alphaKey)!)).toBeDefined();

        yield* setCatalog(false);
        yield* setCatalog(true);
        seed(secrets, alpha);

        beta.listingGate = Promise.resolve();
        betaGate1.resolve();
        const searchResult = yield* Fiber.join(search);
        const matches =
          (
            searchResult.structuredContent as
              | { results?: ReadonlyArray<{ app: string; name: string }> }
              | undefined
          )?.results ?? [];
        expect(matches.some((m) => m.app === betaKey)).toBe(true);
        expect(matches.some((m) => m.app === alphaKey)).toBe(false);

        // Ordinary post-reconnect search on Alpha works cleanly
        const freshSearch = yield* tool("agent_native_tool_search", { query: "create note" });
        const freshMatches =
          (
            freshSearch.structuredContent as
              | { results?: ReadonlyArray<{ app: string; name: string }> }
              | undefined
          )?.results ?? [];
        expect(freshMatches.some((m) => m.app === alphaKey)).toBe(true);
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.live(
    "drops stale runtimeContext tools when Alpha switches accounts while a sibling workspace is still listing",
    () =>
      Effect.gen(function* () {
        const secrets = new Map<string, Uint8Array>();
        const alpha = new SyntheticWorkspace(alphaOrigin, "alpha");
        const beta = new SyntheticWorkspace(betaOrigin, "beta");

        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
          const url = String(input);
          return url.startsWith(alphaOrigin) ? alpha.handle(url, init) : beta.handle(url, init);
        });

        const layer = buildHarness({ secrets });
        yield* Effect.gen(function* () {
          const apps = yield* AgentNativeApps.AgentNativeApps;
          const setCatalog = (alphaAccount: string) =>
            apps.setCatalog({
              apps: [],
              workspaces: [
                {
                  origin: alphaOrigin,
                  workspaceId: alphaId,
                  displayName: "Alpha",
                  account: alphaAccount,
                  apps: [{ path: "/notes", name: "Notes" }],
                },
                {
                  origin: betaOrigin,
                  workspaceId: betaId,
                  displayName: "Beta",
                  account: "acct-beta-1",
                  apps: [{ path: "/notes", name: "Notes" }],
                },
              ],
            });

          yield* setCatalog("acct-alpha-1");
          seed(secrets, alpha);
          seed(secrets, beta);

          const alphaEntry = apps.find(alphaKey)!;
          const connection = Option.getOrThrow(yield* apps.storedConnection(alphaEntry));
          yield* apps.manifest(alphaEntry);
          yield* apps.describe(alphaEntry, connection);
          const betaGate = deferred();
          beta.listingGate = betaGate.promise;
          const ctxFiber = yield* Effect.forkChild(apps.runtimeContext(threadId));
          yield* Effect.promise(() => beta.until(() => beta.listings === 1));
          expect(apps.lastTools(apps.find(alphaKey)!)).toBeDefined();

          alpha.epoch = 2;
          yield* setCatalog("acct-alpha-2");

          beta.listingGate = Promise.resolve();
          betaGate.resolve();
          const guide = yield* Fiber.join(ctxFiber);
          expect(guide).not.toContain("alpha-epoch-1-read");
          expect(guide).toContain("beta-epoch-1-read");

          // After Account 2 connects, runtimeContext reports Account 2's tools cleanly
          yield* apps.connect(apps.find(alphaKey)!, (url) =>
            Effect.promise(async () => {
              await fetch(url, { method: "POST" });
              return true;
            }),
          );
          const freshGuide = yield* apps.runtimeContext(threadId);
          expect(freshGuide).toContain("alpha-epoch-2-read");
          expect(freshGuide).not.toContain("alpha-epoch-1-read");
        }).pipe(Effect.provide(layer), Effect.scoped);
      }),
  );
});
