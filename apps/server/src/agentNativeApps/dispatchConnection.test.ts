import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { connectedWorkspaceId } from "@agent-native/shell/appProfile";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentNativeApps from "./AgentNativeApps.ts";
import * as AppActionApprovalState from "./AppActionApprovalState.ts";

const encoder = new TextEncoder();
const secrets = new Map<string, Uint8Array>();
const testLayer = Layer.merge(AgentNativeApps.layer, AppActionApprovalState.layer).pipe(
  Layer.provide(
    Layer.mock(ServerSecretStore.ServerSecretStore)({
      get: (name: string) => Effect.succeed(Option.fromNullishOr(secrets.get(name))),
      set: (name: string, value: Uint8Array) => Effect.sync(() => void secrets.set(name, value)),
      remove: (name: string) => Effect.sync(() => void secrets.delete(name)),
    }),
  ),
  // Connected workspace apps are previews, so these routing cases run with previews on.
  Layer.provide(ServerSettings.layerTest({ showLabsApps: true })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const route = { threadId: ThreadId.make("thread"), message: "whats on my calendar tomorrow" };
const connect = (entry: { readonly app: string; readonly mcpUrl: string }) =>
  secrets.set(
    `agent-native-app-${encodeURIComponent(entry.app)}`,
    encoder.encode(
      JSON.stringify({ mcpUrl: entry.mcpUrl, headers: { Authorization: "Bearer test" } }),
    ),
  );

describe("Dispatch connection for routing", () => {
  it.effect("is not started until some Labs app is connected", () =>
    Effect.gen(function* () {
      secrets.clear();
      using outbound = vi.spyOn(globalThis, "fetch");
      const apps = yield* AgentNativeApps.AgentNativeApps;
      expect(yield* apps.routeIntent(route)).toEqual({
        status: "not_configured",
        reason: "dispatch_not_connected",
      });
      expect(outbound).not.toHaveBeenCalled();
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "resolves connected app manifests and uses the workspace's Dispatch only when needed",
    () =>
      Effect.gen(function* () {
        secrets.clear();
        const origin = "https://workspace.example";
        const workspaceId = connectedWorkspaceId(origin);
        const fleet = workspaceId + ":fleet";
        const apps = yield* AgentNativeApps.AgentNativeApps;
        yield* apps.setCatalog({
          apps: [{ path: "/mail-2", name: "Mail" }],
          workspaces: [
            {
              origin,
              workspaceId,
              displayName: "Example workspace",
              apps: [{ path: "/fleet", name: "Fleet" }],
            },
          ],
        });
        using noAuthorization = vi.spyOn(globalThis, "fetch");
        expect(yield* apps.routeIntent({ ...route, message: "Open Fleet" })).toEqual({
          status: "ok",
          app: fleet,
          paneChoice: true,
        });
        expect(noAuthorization).not.toHaveBeenCalled();
        connect(apps.find(fleet)!);
        connect(apps.findPane(workspaceId + ":dispatch")!);
        const dispatchCalls: string[] = [];
        let manifestReads = 0;
        let confidence = 0.7;
        noAuthorization.mockImplementation(async (input, init) => {
          const url = String(input);
          if (url === origin + "/fleet/_agent-native/manifest.json") {
            manifestReads++;
            return json({
              id: "fleet",
              routing: { entityNouns: ["runner"], canonicalIntentPhrases: ["queue health"] },
              screens: { jobs: { path: "/jobs" } },
              defaultScreen: "jobs",
              guide: "Find runners and inspect jobs in Fleet.",
            });
          }
          const call = JSON.parse(String(init?.body));
          expect(url).toBe(origin + "/dispatch/mcp");
          dispatchCalls.push(call.params.arguments.text);
          return json({
            jsonrpc: "2.0",
            id: call.id,
            result: {
              structuredContent: { status: "ok", app: "fleet", confidence, paneChoice: true },
            },
          });
        });
        expect(yield* apps.routeIntent({ ...route, message: "show queue health" })).toEqual({
          status: "ok",
          app: fleet,
          paneChoice: true,
        });
        expect(yield* apps.runtimeContext("thread")).toContain(fleet + ": Find runners");
        expect(manifestReads).toBe(1);
        expect(dispatchCalls).toEqual([]);
        expect(
          yield* apps.routeIntent({ ...route, message: "are any managed workers stuck?" }),
        ).toEqual({ status: "ok", app: "none" });
        confidence = 0.9;
        expect(
          yield* apps.routeIntent({ ...route, message: "are any managed workers stuck?" }),
        ).toEqual({ status: "ok", app: fleet });
        expect(dispatchCalls).toHaveLength(2);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("never lists Dispatch as an app", () =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      expect(apps.list().some((entry) => entry.app === "dispatch")).toBe(false);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("Labs app connection and catalog", () => {
  it.effect(
    "connects an app with one device code the desktop approves, then gives the agent its guide",
    () =>
      Effect.gen(function* () {
        secrets.clear();
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const mail = apps.find("mail")!;
        const started: string[] = [];
        let approved = false;
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
          const url = String(input);
          if (url.endsWith("/connect/device/start")) {
            started.push(url);
            return json({
              device_code: "device",
              verification_uri_complete: `${new URL(url).origin}/mail-2/_agent-native/mcp/connect?user_code=ABCD-1234`,
              expires_in: 600,
            });
          }
          return approved
            ? json({ status: "approved", token: "mail-token" })
            : json({ status: "pending" });
        });
        expect(yield* apps.runtimeContext("thread")).not.toContain("<workspace_apps>");
        const first = yield* apps.connectQuietly("mail");
        expect(first).toEqual({
          status: "needs_approval",
          approvalUrl:
            "https://labs.agent-native.com/mail-2/_agent-native/mcp/connect?user_code=ABCD-1234",
        });
        // Asked again before the pane approved: the same code, never a second one.
        expect(yield* apps.connectQuietly("mail")).toEqual(first);
        approved = true;
        expect(yield* apps.connectQuietly("mail")).toEqual({ status: "connected" });
        expect(started).toEqual([`${mail.mcpUrl}/connect/device/start`]);
        expect(yield* apps.isConnected(mail)).toBe(true);
        expect(yield* apps.runtimeContext("thread")).toContain("mail (Mail)");
        expect(yield* apps.connectQuietly("nope")).toMatchObject({ status: "unavailable" });
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("adopts Dispatch's installed list for the agent and keeps it across restarts", () =>
    Effect.gen(function* () {
      secrets.clear();
      const rows = [
        { path: "/mail-2", name: "Mail" },
        { path: "/recipes", name: "Recipes", icon: "book" },
      ];
      yield* Effect.gen(function* () {
        const apps = yield* AgentNativeApps.AgentNativeApps;
        expect(apps.find("recipes")).toBeUndefined();
        yield* apps.setCatalog({ apps: rows });
        expect(apps.list().map((entry) => entry.app)).toEqual(["mail", "recipes"]);
        expect(apps.find("recipes")?.url).toBe("https://labs.agent-native.com/recipes");
        // An unusable list leaves the last good one in place.
        yield* apps.setCatalog({ apps: [] });
        expect(apps.list()).toHaveLength(2);
      }).pipe(Effect.provide(testLayer));
      const restarted = yield* AgentNativeApps.AgentNativeApps.pipe(Effect.provide(testLayer));
      expect(restarted.list().map((entry) => entry.app)).toEqual(["mail", "recipes"]);
    }),
  );
});

it.effect(
  "keeps connected catalogs and credentials isolated by workspace, and removes disconnected apps",
  () =>
    Effect.gen(function* () {
      secrets.clear();
      const origin = "https://workspace.example";
      const workspaceId = connectedWorkspaceId(origin);
      const catalog = {
        apps: [{ path: "/mail-2", name: "Mail" }],
        workspaces: [
          {
            origin,
            workspaceId,
            displayName: "Example workspace",
            apps: [
              { path: "/mail-2", name: "Workspace mail" },
              { path: "/fleet", name: "Fleet" },
              { path: "/crm-2", name: "Workspace CRM" },
            ],
          },
        ],
      };
      yield* Effect.gen(function* () {
        const apps = yield* AgentNativeApps.AgentNativeApps;
        expect(apps.list().some((entry) => entry.url.includes("agent-workspace.builder.io"))).toBe(
          false,
        );
        yield* apps.setCatalog(catalog);
        expect(apps.list().map((entry) => entry.app)).toEqual([
          "mail",
          `${workspaceId}:mail-2`,
          `${workspaceId}:fleet`,
          `${workspaceId}:crm-2`,
        ]);
        expect(apps.find(`${workspaceId}:mail-2`)?.url).toBe(`${origin}/mail-2`);
        connect(apps.find("mail")!);
        const requests: string[] = [];
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
          requests.push(String(input));
          return json({
            device_code: "workspace-code",
            verification_uri_complete: `${origin}/dispatch/mcp/connect?user_code=ABCD`,
            expires_in: 600,
          });
        });
        expect(yield* apps.connectQuietly(`${workspaceId}:dispatch`)).toMatchObject({
          status: "needs_approval",
          approvalUrl: `${origin}/dispatch/mcp/connect?user_code=ABCD`,
        });
        expect(requests).toEqual([`${origin}/dispatch/mcp/connect/device/start`]);
      }).pipe(Effect.provide(testLayer));
      yield* Effect.gen(function* () {
        const restarted = yield* AgentNativeApps.AgentNativeApps;
        expect(restarted.find(`${workspaceId}:fleet`)?.url).toBe(`${origin}/fleet`);
        yield* restarted.setCatalog({ apps: catalog.apps, workspaces: [] });
        expect(restarted.list().map((entry) => entry.app)).toEqual(["mail"]);
        expect(yield* restarted.connectQuietly(`${workspaceId}:fleet`)).toEqual({
          status: "unavailable",
          reason: "unknown_app",
        });
      }).pipe(Effect.provide(testLayer));
    }),
);

it.effect(
  "discovers a connected workspace through its own Dispatch device authorization and MCP list_apps",
  () =>
    Effect.gen(function* () {
      secrets.clear();
      const origin = "https://workspace.example";
      const workspaceId = connectedWorkspaceId(origin);
      const apps = yield* AgentNativeApps.AgentNativeApps;
      yield* apps.setCatalog({
        apps: [{ path: "/mail-2", name: "Mail" }],
        workspaces: [
          {
            origin,
            workspaceId,
            displayName: "Example",
            apps: [{ path: "/dispatch", name: "Dispatch" }],
          },
        ],
      });
      let authorized = false;
      const requests: string[] = [];
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        requests.push(String(input));
        if (String(input).endsWith("/device/start"))
          return json({
            device_code: "workspace-code",
            verification_uri_complete: `${origin}/dispatch/mcp/connect?user_code=ABCD`,
            expires_in: 600,
          });
        if (String(input).endsWith("/device/poll"))
          return json(
            authorized
              ? { status: "approved", token: "workspace-test-token" }
              : { status: "pending" },
          );
        const call = JSON.parse(String(init?.body));
        expect(call.params.name).toBe("list_apps");
        return json({
          jsonrpc: "2.0",
          id: call.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  apps: [
                    { id: "fleet", name: "Fleet", url: `${origin}/fleet` },
                    {
                      id: "for-our-board-we-committed-to-attached-targets-f",
                      name: "Long board app",
                      url: `${origin}/for-our-board-we-committed-to-attached-targets-f`,
                    },
                    { id: "bad", name: "Bad", url: "https://other.example/bad" },
                  ],
                }),
              },
            ],
          },
        });
      });
      const app = `${workspaceId}:dispatch`;
      expect(yield* apps.connectQuietly(app)).toMatchObject({ status: "needs_approval" });
      authorized = true;
      expect(yield* apps.connectQuietly(app)).toEqual({
        status: "connected",
        catalog: [{ path: "/fleet", name: "Fleet" }],
      });
      expect(requests.every((url) => url.startsWith(origin))).toBe(true);
      expect(requests.filter((url) => url.endsWith("/device/start"))).toHaveLength(1);
      expect([...secrets.keys()].every((name) => !/[<>:"/\\|?*]/.test(name))).toBe(true);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "resolves connected apps by shell key or unique app id across workspaces, keeps Dispatch out of find, and authenticates manifest reads",
  () =>
    Effect.gen(function* () {
      secrets.clear();
      const originA = "https://workspace-a.example";
      const originB = "https://workspace-b.example";
      const workspaceA = connectedWorkspaceId(originA);
      const workspaceB = connectedWorkspaceId(originB);
      const notebook = `${workspaceA}:notebook`;
      const inventory = `${workspaceB}:inventory`;
      const apps = yield* AgentNativeApps.AgentNativeApps;
      yield* apps.setCatalog({
        apps: [{ path: "/mail-2", name: "Mail" }],
        workspaces: [
          {
            origin: originA,
            workspaceId: workspaceA,
            displayName: "workspace-a.example",
            apps: [{ path: "/notebook", name: "Field Notebook" }],
          },
          {
            origin: originB,
            workspaceId: workspaceB,
            displayName: "Warehouse Ops",
            apps: [{ path: "/inventory", name: "Stock Inventory" }],
          },
        ],
      });
      expect(apps.find("dispatch")).toBeUndefined();
      expect(apps.find(`${workspaceA}:dispatch`)).toBeUndefined();
      expect(apps.find(`${workspaceB}:dispatch`)).toBeUndefined();
      expect(apps.findPane("dispatch")?.url).toBe("https://labs.agent-native.com/dispatch");
      expect(apps.findPane(`${workspaceA}:dispatch`)?.url).toBe(`${originA}/dispatch`);
      expect(apps.findPane(`${workspaceB}:dispatch`)?.url).toBe(`${originB}/dispatch`);
      expect(apps.find("notebook")?.app).toBe(notebook);
      expect(apps.find(JSON.stringify([workspaceA, "notebook"]))?.app).toBe(notebook);
      expect(apps.find("inventory")?.app).toBe(inventory);
      expect(apps.find(JSON.stringify([workspaceB, "inventory"]))?.app).toBe(inventory);
      expect(apps.find(JSON.stringify(["beta", "mail"]))?.app).toBe("mail");
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = String(input);
        const auth = new Headers(init?.headers).get("authorization");
        if (url === `${originB}/inventory/_agent-native/manifest.json`) {
          if (auth !== "Bearer test") return new Response("Unauthorized", { status: 401 });
          return json({
            id: "inventory",
            displayName: "Stock Inventory",
            guide: "Track warehouse stock levels and restock orders.",
            screens: { stock: { path: "/stock" } },
          });
        }
        return new Response("Not found", { status: 404 });
      });
      // An unauthenticated manifest probe before connection must not cache out the authenticated read.
      expect(yield* apps.manifest(apps.find(inventory)!)).toBeUndefined();
      connect(apps.find(inventory)!);
      expect(yield* apps.runtimeContext("thread")).toContain(
        `${inventory}: Track warehouse stock levels and restock orders.`,
      );
    }).pipe(Effect.provide(testLayer)),
);
