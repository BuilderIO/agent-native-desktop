import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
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
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const route = { threadId: ThreadId.make("thread"), message: "whats on my calendar tomorrow" };
const connect = (entry: { readonly app: string; readonly mcpUrl: string }) =>
  secrets.set(
    `agent-native-app-${entry.app}`,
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
    "starts one authorization once a Labs app is connected, then routes after it is approved",
    () =>
      Effect.gen(function* () {
        secrets.clear();
        const apps = yield* AgentNativeApps.AgentNativeApps;
        connect(apps.list()[0]!);
        const requested: string[] = [];
        let approved = false;
        using outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
          const url = String(input);
          requested.push(url);
          if (url.endsWith("/dispatch/mcp/connect/device/start"))
            return json({
              device_code: "device",
              verification_uri_complete: `${new URL(url).origin}/dispatch/mcp/connect?user_code=ABCD-1234`,
              interval: 2,
              expires_in: 600,
            });
          if (url.endsWith("/connect/device/poll"))
            return approved
              ? json({ status: "approved", token: "dispatch-token" })
              : json({ status: "pending" });
          const call = JSON.parse(String(init?.body));
          if (call.method === "initialize")
            return json({ jsonrpc: "2.0", id: call.id, result: {} });
          return json({
            jsonrpc: "2.0",
            id: call.id,
            result: {
              content: [{ type: "text", text: JSON.stringify({ status: "ok", app: "calendar" }) }],
            },
          });
        });
        const first = yield* apps.routeIntent(route);
        expect(first).toMatchObject({
          status: "not_configured",
          reason: "dispatch_not_connected",
          approvalUrl: expect.stringContaining("/dispatch/mcp/connect?user_code=ABCD-1234"),
        });
        // Still pending: the same code is offered again, not a new one.
        const again = yield* apps.routeIntent(route);
        expect(again).toMatchObject({
          approvalUrl: first.status === "ok" ? "" : first.approvalUrl,
        });
        expect(requested.filter((url) => url.endsWith("/device/start"))).toHaveLength(1);
        expect(secrets.has("agent-native-app-dispatch")).toBe(false);

        approved = true;
        expect(yield* apps.routeIntent(route)).toMatchObject({ status: "ok", app: "calendar" });
        expect(requested.filter((url) => url.endsWith("/device/start"))).toHaveLength(1);
        expect(secrets.has("agent-native-app-dispatch")).toBe(true);
        expect(outbound).toHaveBeenCalled();
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("never lists Dispatch as an app", () =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      expect(apps.list().some((entry) => entry.app === "dispatch")).toBe(false);
    }).pipe(Effect.provide(testLayer)),
  );
});
