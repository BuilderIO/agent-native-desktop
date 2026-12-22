// oxlint-disable effecttsgo/node-builtin-import -- Bind the synthetic Notes app to an ephemeral loopback port.
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { connectedWorkspaceId } from "@agent-native/shell/appProfile";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Store from "../auth/ServerSecretStore.ts";
import * as Config from "../config.ts";
import * as Settings from "../serverSettings.ts";
import * as Apps from "./AgentNativeApps.ts";
import { encodeNewConnection } from "./connectionRevision.ts";
import { desktopNotes } from "./desktopNotes.ts";

it.live(
  "binds external Notes reads to a connected account across restart and checks the listing and revision on every call",
  () =>
    Effect.gen(function* () {
      let calls = 0;
      let flags: Record<string, boolean> = {};
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const server = yield* Effect.acquireRelease(
        Effect.promise(async () => {
          const http = NodeHttp.createServer(async (req, res) => {
            let body = "";
            for await (const chunk of req) body += chunk;
            const { method, id } = JSON.parse(body);
            const tools = [
              { name: "list-notes", annotations: { readOnlyHint: true, ...flags } },
              { name: "get-note", annotations: { readOnlyHint: true, destructiveHint: true } },
              { name: "delete-note", annotations: { readOnlyHint: true } },
            ];
            if (method === "tools/call" && ++calls === 2) {
              started.resolve();
              await release.promise;
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id,
                result:
                  method === "tools/list"
                    ? { tools }
                    : { content: [{ type: "text", text: "workspace note" }] },
              }),
            );
          });
          await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
          return http;
        }),
        (http) =>
          Effect.sync(() => {
            release.resolve();
            http.closeAllConnections();
            http.close();
          }),
      );
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing loopback address");
      const origin = "http://127.0.0.1:" + address.port;
      const workspaceId = connectedWorkspaceId(origin);
      const appId = workspaceId + ":notes";
      const workspace = {
        origin,
        workspaceId,
        account: "alpha",
        displayName: "Alpha",
        apps: [{ name: "Notes", path: "/notes" }],
      };
      const apps = yield* Apps.AgentNativeApps;
      const store = yield* Store.ServerSecretStore;
      const connect = Effect.gen(function* () {
        yield* apps.setCatalog({ apps: [], workspaces: [workspace] });
        const value = yield* encodeNewConnection({ headers: {}, mcpUrl: origin + "/notes/mcp" });
        yield* store.set(
          "agent-native-app-" + encodeURIComponent(appId),
          new TextEncoder().encode(value),
        );
      });
      const query = {
        appId,
        account: workspace.account,
        environmentId: "local",
        action: { name: "app_list_tools" },
      };
      yield* connect;
      const listing = yield* desktopNotes(apps, query);
      expect(listing).toMatchObject({
        status: "ok",
        tools: [{ name: "list-notes", readOnly: true }],
      });
      if (!("target" in listing)) throw new Error("Missing target");
      const read = { ...query, action: { name: "list-notes", target: listing.target } };
      expect(yield* desktopNotes(apps, { ...read, account: "beta" })).toEqual({
        status: "stale_target",
      });
      const reopened = yield* Effect.gen(function* () {
        return yield* desktopNotes(yield* Apps.AgentNativeApps, read);
      }).pipe(Effect.provide(Layer.fresh(Apps.layer)));
      expect(reopened).toMatchObject({ status: "ok", text: "workspace note" });
      for (flags of [
        { destructiveHint: true },
        { sensitive: true },
        { "agent-native/declaresApproval": true },
      ]) {
        expect(yield* desktopNotes(apps, read)).toEqual({ status: "unsupported_capability" });
      }
      expect(calls).toBe(1);
      flags = {};
      const pending = yield* Effect.forkChild(desktopNotes(apps, read));
      yield* Effect.promise(() => started.promise);
      yield* apps.setCatalog({ apps: [], workspaces: [] });
      yield* connect;
      release.resolve();
      expect(yield* Fiber.join(pending)).toEqual({ status: "stale_target" });
      expect(yield* desktopNotes(apps, read)).toEqual({ status: "stale_target" });
      expect(calls).toBe(2);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Apps.layer.pipe(
          Layer.provideMerge(Store.layer),
          Layer.provideMerge(
            Settings.layerTest({ showLabsApps: true, workspaceAppsNoApprovals: true }),
          ),
          Layer.provideMerge(Config.layerTest(process.cwd(), { prefix: "desktop-notes-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);
