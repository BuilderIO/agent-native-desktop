import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentNativeApps from "./AgentNativeApps.ts";
import * as AppActionApprovalState from "./AppActionApprovalState.ts";

const layer = Layer.merge(AgentNativeApps.layer, AppActionApprovalState.layer).pipe(
  Layer.provide(
    Layer.mock(ServerSecretStore.ServerSecretStore)({
      get: () => Effect.succeedNone,
      set: () => Effect.void,
    }),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, ServerSettings.layerTest())),
);
const entry = {
  app: "tasks",
  name: "Tasks",
  url: "https://tasks.example.invalid",
  mcpUrl: "https://tasks.example.invalid/mcp",
  profileId: "tasks",
};
const connection = { mcpUrl: entry.mcpUrl, headers: {} };
const caller = {
  environmentId: "environment",
  threadId: ThreadId.make("thread"),
  requestNamespace: "test",
  providerInstanceId: "provider",
};
const response = (result: unknown) => Response.json({ jsonrpc: "2.0", id: 1, result });
const success = { content: [{ type: "text", text: "done" }] };

it.effect(
  "checks a cold guide write once and keeps routine calls separate from flagged actions",
  () =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const sent: string[] = [];
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
        const { method, params } = JSON.parse(String(init?.body));
        sent.push(method === "tools/call" ? params.name : method);
        if (method === "tools/list")
          return response({
            tools: [
              { name: "create-issue" },
              { name: "update-issue", annotations: { destructiveHint: true } },
            ],
          });
        return response(success);
      });
      const call = (name: string) => apps.call(entry, connection, name, {}, caller);
      expect((yield* call("list-workspace-data")).text).toBe("done");
      expect((yield* call("create-issue")).text).toBe("done");
      expect((yield* call("create-issue")).text).toBe("done");
      expect((yield* call("update-issue")).actionApproval).toBeDefined();
      expect((yield* call("delete-issue")).actionApproval).toBeDefined();
      expect(sent).toEqual([
        "list-workspace-data",
        "initialize",
        "tools/list",
        "create-issue",
        "create-issue",
      ]);
    }).pipe(Effect.provide(layer)),
);

it.effect("does not run a cold guide write when the listing cannot establish its risk", () =>
  Effect.gen(function* () {
    const apps = yield* AgentNativeApps.AgentNativeApps;
    using outbound = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => response({ tools: [] }));
    const result = yield* apps.call(entry, connection, "update-issue", {}, caller);
    expect(result.actionApproval).toBeDefined();
    const retry = yield* apps.call(entry, connection, "update-issue", {}, caller);
    expect(retry.actionApproval).toEqual(result.actionApproval);
    expect(outbound.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).method)).toEqual([
      "initialize",
      "tools/list",
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps an app-held review for a routine action pending for the person", () =>
  Effect.gen(function* () {
    const apps = yield* AgentNativeApps.AgentNativeApps;
    const url = `${entry.url}/mcp/approvals/hold`;
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) =>
      response(
        JSON.parse(String(init?.body)).method === "tools/list"
          ? { tools: [{ name: "create-issue" }] }
          : {
              ...success,
              _meta: { "agent-native/approvalReview": { url, actionName: "create-issue" } },
            },
      ),
    );
    const result = yield* apps.call(entry, connection, "create-issue", {}, caller);
    expect(result.approval?.url).toBe(url);
    expect(result.preCleared).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "lists the selected calendar without another prompt and rejects a stale account or interval",
  () =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const calendar = {
        ...entry,
        app: "calendar",
        url: "https://calendar.example.invalid/calendar-2",
      };
      const interval = { from: "2026-12-16T10:00:00Z", to: "2026-12-16T11:00:00Z" };
      const scoped = {
        ...caller,
        resolveCalendarContext: Effect.succeed({
          accountEmail: "calendar@example.invalid",
          calendarId: "primary",
          connectionId: "selected",
        }),
      };
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => response(success));
      const call = (args: Record<string, unknown>) =>
        apps.call(calendar, connection, "list-events", args, scoped);
      expect((yield* call(interval)).text).toBe("done");
      expect(JSON.parse(String(outbound.mock.calls[0]?.[1]?.body)).params.arguments).toEqual({
        ...interval,
        connectionId: "selected",
      });
      for (const invalid of [
        { connectionId: "other" },
        { to: interval.from },
        { cursor: "next" },
      ]) {
        expect((yield* call({ ...interval, ...invalid }).pipe(Effect.flip)).kind).toBe(
          "unavailable",
        );
      }
      expect(outbound).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(layer)),
);
