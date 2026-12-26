import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { isPreClearedAppReview } from "@t3tools/contracts/agentNativeApps";
import { ServerSettingsError } from "@t3tools/contracts/settings";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import { appActionApprovalMessage } from "../../../../packages/client-runtime/src/appActionApproval.ts";
import * as AgentNativeApps from "./AgentNativeApps.ts";
import * as AppActionApprovalState from "./AppActionApprovalState.ts";
import * as PubSub from "effect/PubSub";

const entry = {
  app: "calendar",
  name: "Calendar",
  url: "https://calendar.example.invalid",
  mcpUrl: "https://calendar.example.invalid/mcp",
  profileId: "calendar",
};
const connection = { mcpUrl: entry.mcpUrl, headers: {} };
const caller = {
  environmentId: "environment",
  threadId: ThreadId.make("thread"),
  requestNamespace: "credential",
  providerInstanceId: "provider",
};
const args = { operation: { type: "invite", attendees: ["a@example.com"], eventId: "event" } };
const testLayer = Layer.merge(AgentNativeApps.layer, AppActionApprovalState.layer).pipe(
  Layer.provide(
    Layer.mock(ServerSecretStore.ServerSecretStore)({
      get: () => Effect.succeedNone,
      set: () => Effect.void,
    }),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const response = (result: unknown) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
    headers: { "content-type": "application/json" },
  });
const success = { content: [{ type: "text", text: "done" }] };
const toolListing = [
  ...["manage-event", "create-event", "create-draft", "manage-gmail-thread"].map((name) => ({
    name,
    annotations: { destructiveHint: true, "agent-native/declaresApproval": true },
  })),
  ...["send-email", "delete-event", "delete-gmail-snippet", "rename-channel"].map((name) => ({
    name,
    annotations: { destructiveHint: true },
  })),
  { name: "create-note" },
  { name: "update-note", annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "list-notes" },
  { name: "list-resource-shares", annotations: { readOnlyHint: true } },
  { name: "read", annotations: { readOnlyHint: true } },
];
const declareTools = (app: typeof entry) =>
  Effect.gen(function* () {
    const apps = yield* AgentNativeApps.AgentNativeApps;
    using _fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_url, init) =>
        response(
          JSON.parse(String(init?.body)).method === "tools/list" ? { tools: toolListing } : {},
        ),
      );
    yield* apps.describe(app, connection);
  });

it.effect("passes the pane's tab ID through MCP without changing the stored connection", () =>
  Effect.gen(function* () {
    const apps = yield* AgentNativeApps.AgentNativeApps;
    const tabs: (string | null)[] = [];
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
      tabs.push(new Headers(init?.headers).get("x-agent-native-browser-tab"));
      return response(success);
    });
    yield* apps.call(
      entry,
      connection,
      "view-screen",
      {},
      { ...caller, browserTabId: "pane-tab_1" },
    );
    yield* apps.call(entry, connection, "view-screen", {}, caller);
    expect(tabs).toEqual(["pane-tab_1", null]);
    expect(connection.headers).toEqual({});
  }).pipe(Effect.provide(testLayer)),
);

describe("Labs app catalog", () => {
  it.effect("applies multiple permissive URL overrides outside desktop smoke", () => {
    vi.stubEnv("AGENT_NATIVE_DESKTOP_SMOKE", "0");
    vi.stubEnv(
      "AGENT_NATIVE_APP_URL_OVERRIDES",
      "mail=http://127.0.0.1:1, calendar=http://127.0.0.1:2",
    );
    return Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      expect(apps.list().filter((app) => ["mail", "calendar"].includes(app.app))).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ app: "mail", url: "http://127.0.0.1:1/" }),
          expect.objectContaining({ app: "calendar", url: "http://127.0.0.1:2/" }),
        ]),
      );
    }).pipe(
      Effect.provide(
        testLayer.pipe(
          Layer.provide(ServerSettings.ServerSettingsService.layerTest({ showLabsApps: true })),
        ),
      ),
      Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
    );
  });

  it.effect("finds a first-party app by the Store id that store_find_apps returned", () =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      // The Store lists these as mail-2 and calendar-2; the chat tools know them as mail and calendar.
      for (const [storeId, app] of [
        ["mail-2", "mail"],
        ["calendar-2", "calendar"],
        ["Mail-2", "mail"],
        ["clips", "clips"],
        ["design", "design"],
      ] as const) {
        expect(apps.find(storeId)?.app, storeId).toBe(app);
        expect(apps.findPane(storeId)?.app, storeId).toBe(app);
      }
      // Apps the Store does not offer keep their own names, and a mismatch stays a mismatch.
      expect(apps.find("tasks-2")).toBeUndefined();
      expect(apps.find("content-2")).toBeUndefined();
      expect(apps.find("slack-2")).toBeUndefined();
      expect(apps.find("dispatch")).toBeUndefined();
      expect(apps.find("other:mail-2")).toBeUndefined();
    }).pipe(
      Effect.provide(
        testLayer.pipe(
          Layer.provide(ServerSettings.ServerSettingsService.layerTest({ showLabsApps: true })),
        ),
      ),
    ),
  );

  it.effect(
    "ignores non-loopback, credentialed, and non-http overrides outside desktop smoke",
    () => {
      vi.stubEnv("AGENT_NATIVE_DESKTOP_SMOKE", "0");
      vi.stubEnv(
        "AGENT_NATIVE_APP_URL_OVERRIDES",
        "mail=https://evil.example.com,calendar=http://192.168.1.5:3000,tasks=http://127.0.0.1.evil.com,crm=http://user:pass@127.0.0.1:3000,slides=file:///etc/passwd",
      );
      return Effect.gen(function* () {
        const apps = yield* AgentNativeApps.AgentNativeApps;
        expect(apps.find("mail")?.url).toBe("https://labs.agent-native.com/mail-2");
        expect(apps.find("calendar")?.url).toBe("https://labs.agent-native.com/calendar-2");
        expect(apps.find("tasks")?.url).toBe("https://labs.agent-native.com/tasks-2");
        expect(apps.find("crm")).toBeUndefined();
        expect(apps.find("slides")).toBeUndefined();
      }).pipe(
        Effect.provide(
          testLayer.pipe(
            Layer.provide(ServerSettings.ServerSettingsService.layerTest({ showLabsApps: true })),
          ),
        ),
        Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
      );
    },
  );

  it.effect("omits every unoverridden Labs app during desktop smoke", () => {
    vi.stubEnv("AGENT_NATIVE_DESKTOP_SMOKE", "1");
    vi.stubEnv("AGENT_NATIVE_APP_URL_OVERRIDES", "mail=http://127.0.0.1:4885");
    return Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      expect(apps.list().map((app) => app.app)).toEqual(["mail"]);
      expect(apps.list().every((app) => !app.url.includes("labs.agent-native.com"))).toBe(true);
      expect(apps.find("calendar")).toBeUndefined();
    }).pipe(
      Effect.provide(
        testLayer.pipe(
          Layer.provide(ServerSettings.ServerSettingsService.layerTest({ showLabsApps: true })),
        ),
      ),
      Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
    );
  });

  // K-DISP-1-2: "show my apps" opens Dispatch's /apps pane. The agent still may not call Dispatch
  // as an app, but a pane open must find it, or the agent reports that it could not open the pane.
  it.effect("opens the Dispatch pane by name without listing Dispatch as an app", () =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      expect(apps.list().some((app) => app.app === "dispatch")).toBe(false);
      expect(apps.find("dispatch")).toBeUndefined();
      expect(apps.findPane("Dispatch")).toMatchObject({
        app: "dispatch",
        url: "https://labs.agent-native.com/dispatch",
      });
      expect(apps.findPane("mail")?.app).toBe("mail");
      expect(apps.findPane("nope")).toBeUndefined();
    }).pipe(
      Effect.provide(
        testLayer.pipe(
          Layer.provide(ServerSettings.ServerSettingsService.layerTest({ showLabsApps: true })),
        ),
      ),
    ),
  );

  it.effect.each([false, true])(
    "applies catalog visibility independently of the legacy preference (%s)",
    (enabled) =>
      Effect.gen(function* () {
        const apps = yield* AgentNativeApps.AgentNativeApps;
        expect(apps.find("crm")).toBeUndefined();
        expect(apps.find("merge")).toBeDefined();
        expect(apps.list().some((app) => app.app === "mail")).toBe(true);
        yield* apps.setCatalog({
          apps: [
            { path: "/mail-2", name: "Mail" },
            { path: "/crm-2", name: "CRM" },
            { path: "/forms-2", name: "Forms" },
            { path: "/custom-app", name: "Custom app" },
          ],
        });
        expect(apps.list().map((app) => app.app)).toEqual(["mail", "forms", "custom-app"]);
        expect(apps.find("CRM")).toBeUndefined();
        expect(apps.find("Forms")).toBeDefined();
      }).pipe(
        Effect.provide(
          testLayer.pipe(
            Layer.provide(
              ServerSettings.ServerSettingsService.layerTest({ showLabsApps: enabled }),
            ),
          ),
        ),
      ),
  );
});

describe("injected app schemas", () => {
  it.effect.each([false, true])("binds a Calendar list review (turn grant %s)", (proven) =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const app = { ...entry, url: entry.url + "/calendar-2" };
      const sent: unknown[] = [];
      using _outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)).params.arguments);
        return response(success);
      });
      const input = {
        from: "2026-12-13T23:00:00Z",
        to: "2026-12-13T23:01:00Z",
        format: "summary",
      };
      let active = "selected";
      let grantsRequested = 0;
      const scoped = {
        ...caller,
        ...(proven
          ? {
              turnGrant: Effect.sync(() => {
                grantsRequested++;
                return { id: "turn-grant", isValid: Effect.succeed(true) };
              }),
            }
          : {}),
        resolveCalendarContext: Effect.sync(() =>
          active
            ? { calendarId: "primary", accountEmail: "qa@example.test", connectionId: active }
            : undefined,
        ),
      };
      const read = (args: Record<string, unknown> = input) =>
        apps.call(app, connection, "list-events", args, scoped);
      const first = (yield* read()).actionApproval;
      expect(first).toBeDefined();
      expect(sent).toEqual([]);
      const pending = yield* apps.listActionApprovals(
        { threadId: caller.threadId },
        caller.environmentId,
      );
      expect(pending).toMatchObject([
        {
          id: first!.id,
          accountEmail: "qa@example.test",
          tool: "list-events",
          arguments: input,
        },
      ]);
      const decision = {
        id: first!.id,
        app: app.app,
        tool: "list-events",
        threadId: caller.threadId,
        decision: "approve" as const,
        arguments: input,
      };
      expect(
        (yield* apps
          .decideActionApproval({ ...decision, tool: "manage-event" }, caller.environmentId)
          .pipe(Effect.flip)).reason,
      ).toBe("call_mismatch");
      yield* apps.decideActionApproval(decision, caller.environmentId);
      active = "";
      expect((yield* read().pipe(Effect.flip)).kind).toBe("unavailable");
      active = "*";
      expect((yield* read().pipe(Effect.flip)).kind).toBe("unavailable");
      active = "other";
      const changed = (yield* read()).actionApproval;
      expect(changed).toBeDefined();
      expect(changed!.id).not.toBe(first!.id);
      expect((yield* read({ ...input, connectionId: "selected" }).pipe(Effect.flip)).kind).toBe(
        "unavailable",
      );
      active = "selected";
      for (const invalid of [{ to: input.from }, { from: "invalid" }, { cursor: "next" }]) {
        expect((yield* read({ ...input, ...invalid }).pipe(Effect.flip)).kind).toBe("unavailable");
      }
      expect(
        (yield* apps.call(app, connection, "list-events", input, caller).pipe(Effect.flip)).kind,
      ).toBe("unavailable");
      expect((yield* read({ ...input, to: "2026-12-13T23:02:00Z" })).actionApproval).toBeDefined();
      expect(sent).toEqual([]);
      expect(grantsRequested).toBe(0);
      yield* read();
      expect(sent).toEqual([{ ...input, connectionId: "selected" }]);
      expect((yield* read()).actionApproval).toBeDefined();
      expect(sent).toHaveLength(1);
      expect(grantsRequested).toBe(proven ? 1 : 0);
      expect(
        new Headers(_outbound.mock.calls[0]?.[1]?.headers).has("x-agent-native-turn-grant"),
      ).toBe(proven);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "resolves the own-calendar handle across threads without changing explicit targets",
    () =>
      Effect.gen(function* () {
        yield* declareTools(entry);
        const sent: unknown[] = [];
        using outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
          sent.push(JSON.parse(String(init?.body)).params.arguments);
          return response(success);
        });
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const input = {
          operation: "create",
          calendarId: "workspace-own-calendar",
          attendees: [],
          sendUpdates: "none",
        };
        const missing = yield* Effect.exit(
          apps.call(entry, connection, "manage-event", input, caller),
        );
        expect(missing._tag).toBe("Failure");
        expect(outbound).not.toHaveBeenCalled();
        let resolutions = 0;
        const firstCaller = {
          ...caller,
          resolveCalendarContext: Effect.sync(() => {
            resolutions++;
            return { calendarId: "opaque-own-id", accountEmail: "user@example.com" };
          }),
        };
        yield* apps.call(entry, connection, "manage-event", input, firstCaller);
        expect(resolutions).toBe(1);
        yield* apps.call(entry, connection, "manage-event", input, {
          ...caller,
          threadId: ThreadId.make("new-chat"),
        });
        yield* apps.call(
          entry,
          connection,
          "manage-event",
          { ...input, calendarId: "explicit" },
          caller,
        );
        for (const calendarId of ["user@example.com", " USER@EXAMPLE.COM ", undefined]) {
          yield* apps.call(entry, connection, "manage-event", { ...input, calendarId }, caller);
        }
        yield* apps.call(
          entry,
          connection,
          "manage-event",
          { ...input, calendarId: "other@example.com" },
          caller,
        );
        yield* apps.rememberPaneContext(entry, { calendarId: "new-own-id" });
        yield* apps.call(entry, connection, "manage-event", input, caller);
        expect(sent).toEqual([
          { ...input, calendarId: "opaque-own-id" },
          { ...input, calendarId: "opaque-own-id" },
          { ...input, calendarId: "explicit" },
          { ...input, calendarId: "opaque-own-id" },
          { ...input, calendarId: "opaque-own-id" },
          { ...input, calendarId: "opaque-own-id" },
          { ...input, calendarId: "other@example.com" },
          { ...input, calendarId: "new-own-id" },
        ]);
        const held = yield* apps.call(
          entry,
          connection,
          "manage-event",
          { ...input, attendees: ["guest@example.com"] },
          caller,
        );
        expect(held.actionApproval?.arguments).toEqual({
          ...input,
          calendarId: "new-own-id",
          attendees: ["guest@example.com"],
        });
        expect(outbound).toHaveBeenCalledTimes(8);
        yield* apps.rememberPaneContext(entry, undefined);
        expect(
          (yield* Effect.exit(apps.call(entry, connection, "manage-event", input, caller)))._tag,
        ).toBe("Failure");
        expect(outbound).toHaveBeenCalledTimes(8);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each([undefined, "workspace-own-calendar", " USER@EXAMPLE.COM "])(
    "resolves a cold own-calendar target %s once for concurrent calls across threads",
    (calendarId) =>
      Effect.gen(function* () {
        yield* declareTools(entry);
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const started = yield* Deferred.make<void>();
        const identity = yield* Deferred.make<{ calendarId: string; accountEmail: string }>();
        let resolutions = 0;
        const resolveCalendarContext = Effect.gen(function* () {
          resolutions++;
          yield* Deferred.succeed(started, undefined);
          return yield* Deferred.await(identity);
        });
        const sent: unknown[] = [];
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
          sent.push(JSON.parse(String(init?.body)).params.arguments);
          return response(success);
        });
        const input = { operation: "create", calendarId, attendees: [], sendUpdates: "none" };
        const first = yield* apps
          .call(entry, connection, "manage-event", input, {
            ...caller,
            resolveCalendarContext,
          })
          .pipe(Effect.forkChild);
        yield* Effect.raceFirst(Deferred.await(started), Fiber.join(first));
        expect(resolutions).toBe(1);
        const second = yield* apps
          .call(entry, connection, "manage-event", input, {
            ...caller,
            threadId: ThreadId.make("second"),
            resolveCalendarContext,
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        expect(resolutions).toBe(1);
        expect(sent).toHaveLength(0);
        yield* Deferred.succeed(identity, {
          calendarId: "own-id",
          accountEmail: "user@example.com",
        });
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        yield* apps.call(entry, connection, "manage-event", input, {
          ...caller,
          resolveCalendarContext,
        });
        expect(resolutions).toBe(1);
        expect(sent).toEqual(Array.from({ length: 3 }, () => ({ ...input, calendarId: "own-id" })));
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("creates on the primary calendar without reading the guest's identity", () =>
    Effect.gen(function* () {
      yield* declareTools(entry);
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const sent: unknown[] = [];
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)).params.arguments);
        return response(success);
      });
      const event = { title: "QA sweep", startAt: "2026-11-18T14:00", endAt: "2026-11-18T14:30" };
      const lookup = { ...caller, resolveCalendarContext: Effect.die("no identity lookup") };
      yield* apps.call(
        entry,
        connection,
        "create-event",
        { ...event, calendarId: "workspace-own-calendar" },
        lookup,
      );
      yield* apps.call(entry, connection, "create-event", event, lookup);
      expect(sent).toEqual([event, event]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("bounds a stalled identity lookup and retries it on the next call", () =>
    Effect.gen(function* () {
      yield* declareTools(entry);
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const started = yield* Deferred.make<void>();
      let resolutions = 0;
      const resolveCalendarContext = Effect.gen(function* () {
        resolutions++;
        if (resolutions > 1) return { calendarId: "own-id", accountEmail: "user@example.com" };
        yield* Deferred.succeed(started, undefined);
        return yield* Effect.never;
      });
      const sent: unknown[] = [];
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)).params.arguments);
        return response(success);
      });
      const input = { operation: "create", calendarId: "workspace-own-calendar" };
      const call = apps
        .call(entry, connection, "manage-event", input, {
          ...caller,
          resolveCalendarContext,
        })
        .pipe(Effect.exit);
      const pending = yield* call.pipe(Effect.forkChild);
      yield* Effect.raceFirst(Deferred.await(started), Fiber.join(pending));
      expect(resolutions).toBe(1);
      yield* TestClock.adjust("10 seconds");
      expect((yield* Fiber.join(pending))._tag).toBe("Failure");
      expect(sent).toHaveLength(0);
      expect((yield* call)._tag).toBe("Success");
      expect(resolutions).toBe(2);
      expect(sent).toEqual([{ ...input, calendarId: "own-id" }]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "credits only connected apps delivered to this thread and preserves discovery for other tools",
    () =>
      Effect.gen(function* () {
        using _outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => new Response("missing", { status: 404 }));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const mail = apps.find("mail")!;
        const calendar = apps.find("calendar")!;
        const pane = {
          appId: mail.app,
          url: mail.url + "/thread/previous",
          title: "Previous thread",
          selection: "data-mail-thread-id=previous",
        };
        const guard = { entry: mail, epoch: yield* apps.credentialEpoch(mail) };
        expect(yield* apps.rememberThreadPane("thread-a", pane, 1, guard)).toMatchObject({
          delta: pane,
        });
        const text = yield* apps.runtimeContext("thread-a");
        expect(text).not.toContain(pane.url);
        expect(yield* apps.rememberThreadPane("thread-a", null, 1, guard)).toMatchObject({
          previous: pane,
          delta: null,
        });
        expect(text).toContain("mail (Mail)");
        expect(
          yield* apps.runtimeContext("thread-a", "", {
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        ).not.toContain("custom_app_prepare");
        expect(text).toContain("Not connected:");
        expect(text).toContain("Calendar");
        expect(text).not.toContain("calendar (Calendar)");
        yield* apps.rememberPaneContext(mail, { accountEmail: "user@example.com" });
        expect(yield* apps.runtimeContext("thread-a")).toContain(
          '"accountEmail":"user@example.com"',
        );
        yield* apps.rememberPaneContext(mail, undefined);
        expect(yield* apps.runtimeContext("thread-a")).not.toContain("user@example.com");
        expect(apps.markRead("thread-a", mail, "manage-gmail-draft")).toBe(true);
        expect(apps.markRead("thread-a", mail, "manage-gmail-thread")).toBe(true);
        expect(apps.markRead("thread-b", mail, "manage-gmail-draft")).toBe(false);
        const overrideUrl = "http://127.0.0.1:4173/mail";
        const overridden = { ...mail, url: overrideUrl, mcpUrl: overrideUrl + "/mcp" };
        yield* apps.rememberPaneContext(overridden, { accountEmail: "other@example.com" });
        expect(yield* apps.runtimeContext("thread-a")).not.toContain("other@example.com");
        expect(apps.markRead("thread-a", overridden, "manage-gmail-draft")).toBe(false);
        expect(apps.markRead("thread-a", calendar, "manage-event")).toBe(false);
        expect(apps.markRead("thread-a", mail, "other-write")).toBe(false);
        expect(apps.markRead("thread-a", mail, "other-write")).toBe(true);
      }).pipe(
        Effect.provide(
          AgentNativeApps.layer.pipe(
            Layer.provide(
              Layer.mock(ServerSecretStore.ServerSecretStore)({
                get: (name) =>
                  name === "agent-native-app-mail"
                    ? Effect.succeedSome(
                        new TextEncoder().encode(
                          JSON.stringify({
                            mcpUrl: "https://labs.agent-native.com/mail-2/mcp",
                            headers: {},
                          }),
                        ),
                      )
                    : Effect.succeedNone,
              }),
            ),
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
});

describe("undeclared app writes", () => {
  it.effect(
    "asks only for explicitly destructive tools without app-declared approval while allowing routine writes and reads",
    () =>
      Effect.gen(function* () {
        yield* declareTools(entry);
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => response(success));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const held = yield* apps.call(entry, connection, "rename-channel", { name: "x" }, caller);
        expect(held.actionApproval).toBeDefined();
        expect(outbound).not.toHaveBeenCalled();

        const created = yield* apps.call(entry, connection, "create-note", { title: "a" }, caller);
        expect(created.actionApproval).toBeUndefined();
        const updated = yield* apps.call(entry, connection, "update-note", { title: "b" }, caller);
        expect(updated.actionApproval).toBeUndefined();
        const listed = yield* apps.call(entry, connection, "list-notes", {}, caller);
        expect(listed.actionApproval).toBeUndefined();
        const read = yield* apps.call(entry, connection, "read", {}, caller);
        expect(read.actionApproval).toBeUndefined();
        expect(outbound).toHaveBeenCalledTimes(4);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "allows cold read verbs without a listing while failing closed for uncached non-read tools",
    () =>
      Effect.gen(function* () {
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => response(success));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const coldList = yield* apps.call(entry, connection, "list-notes", {}, caller);
        expect(coldList.actionApproval).toBeUndefined();
        const coldRead = yield* apps.call(entry, connection, "read-note", { id: "1" }, caller);
        expect(coldRead.actionApproval).toBeUndefined();
        expect(outbound).toHaveBeenCalledTimes(2);

        const held = yield* apps.call(entry, connection, "rename-channel", {}, caller);
        expect(held.actionApproval).toBeDefined();
        expect(outbound).toHaveBeenCalledTimes(2);
      }).pipe(Effect.provide(testLayer)),
  );
});

describe("exact app action approvals", () => {
  it.effect("never pre-clears send-email with HTTP read arguments", () =>
    Effect.gen(function* () {
      using outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        response({
          ...success,
          _meta: { "agent-native/approvalReview": { url: `${entry.url}/mcp/approvals/hold` } },
        }),
      );
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const state = yield* AppActionApprovalState.AppActionApprovalState;
      const changes = yield* state.subscribe;
      const input = { method: "GET", path: "/" };
      const result = yield* apps.call(entry, connection, "send-email", input, caller);
      expect(result.actionApproval).toBeDefined();
      expect(state.get(caller.threadId)).toEqual([
        { id: result.actionApproval!.id, headline: "Run send email in Calendar" },
      ]);
      expect(yield* PubSub.take(changes)).toEqual({
        threadId: caller.threadId,
        approvals: state.get(caller.threadId),
      });
      expect(result.preCleared).not.toBe(true);
      expect(outbound).not.toHaveBeenCalled();
      expect(
        yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
      ).toEqual([
        expect.objectContaining({ kind: "desktop_action", tool: "send-email", arguments: input }),
      ]);
      yield* apps.call(entry, connection, "send-email", input, caller);
      yield* TestClock.adjust("5 minutes");
      expect(yield* PubSub.take(changes)).toEqual({ threadId: caller.threadId, approvals: [] });
      expect(state.get(caller.threadId)).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each([
    { app: "calendar", basePath: "/calendar-2", gated: false, turnGrant: false, preCleared: false },
    { app: "calendar", basePath: "/calendar-2", gated: true, turnGrant: false, preCleared: false },
    ...[
      { app: "calendar", basePath: "/calendar-2", tool: "manage-event", gated: false },
      { app: "calendar", basePath: "/calendar", tool: "manage-event", gated: true },
      { app: "calendar", basePath: "/calendar-2", tool: "delete-event", gated: true },
      { app: "mail", basePath: "/mail-2", tool: "delete-gmail-snippet", gated: true },
    ].map((scenario) => ({
      ...scenario,
      input: { operation: "delete", calendarId: "calendar", eventId: "event" },
      turnGrant: false,
      preCleared: scenario.basePath === "/calendar",
    })),
    { app: "tasks", basePath: "/tasks-2", gated: false, turnGrant: false, preCleared: false },
    { app: "tasks", basePath: "/tasks-2", gated: true, turnGrant: false, preCleared: true },
    { app: "tasks", basePath: "/tasks-2", gated: false, turnGrant: true, preCleared: false },
  ])("requires a review click for turn-grant apps or calls: %j", (scenario) =>
    Effect.gen(function* () {
      yield* declareTools(entry);
      const app = { ...entry, app: scenario.app, url: `${entry.url}${scenario.basePath}` };
      const tool =
        "tool" in scenario ? scenario.tool : scenario.gated ? "send-email" : "create-draft";
      const input =
        "input" in scenario ? scenario.input : scenario.gated ? args : { body: "draft" };
      const url = `${app.url}/mcp/approvals/0c8e018d-7c52-41f4-8ae9-79e8532eaff0`;
      using outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        response({
          ...success,
          _meta: { "agent-native/approvalReview": { url, actionName: tool } },
        }),
      );
      const apps = yield* AgentNativeApps.AgentNativeApps;
      if (scenario.gated) {
        const first = (yield* apps.call(app, connection, tool, input, caller)).actionApproval!;
        expect(first).toBeDefined();
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: first.id,
            app: app.app,
            tool,
            arguments: input,
            decision: "approve",
          },
          caller.environmentId,
        );
      }
      const result = yield* apps.call(app, connection, tool, input, {
        ...caller,
        ...(scenario.turnGrant
          ? { turnGrant: Effect.succeed({ id: "turn-grant", isValid: Effect.succeed(true) }) }
          : {}),
      });
      expect(result.actionApproval).toBeUndefined();
      expect(result.preCleared).toBe(scenario.preCleared);
      expect(
        yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
      ).toEqual([
        expect.objectContaining({ kind: "app_review", url, preCleared: scenario.preCleared }),
      ]);
      expect(outbound).toHaveBeenCalledTimes(1);
      expect(
        new Headers(outbound.mock.calls[0]?.[1]?.headers).get("X-Agent-Native-Turn-Grant"),
      ).toBe(scenario.turnGrant ? "turn-grant" : null);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("keeps asking for a delete that merely claims to be a server-issued inverse", () =>
    Effect.gen(function* () {
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => response(success));
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const input = {
        operation: "delete",
        eventId: "event",
        serverIssuedInverse: true,
        caller: { serverIssuedInverse: true },
      };
      const result = yield* apps.call(entry, connection, "manage-event", input, caller);
      expect(result.actionApproval).toBeDefined();
      expect(outbound).not.toHaveBeenCalled();
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("lists only pending records in the caller's environment and thread", () =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
        .actionApproval!;
      yield* apps.call(entry, connection, "manage-event", args, {
        ...caller,
        environmentId: "other",
      });
      yield* apps.call(entry, connection, "manage-event", args, {
        ...caller,
        threadId: ThreadId.make("other"),
      });
      expect(
        yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
      ).toEqual([{ ...first, kind: "desktop_action", app: entry.app, tool: "manage-event" }]);
      yield* apps.decideActionApproval(
        {
          threadId: caller.threadId,
          id: first.id,
          app: entry.app,
          tool: "manage-event",
          arguments: args,
          decision: "approve",
        },
        caller.environmentId,
      );
      expect(
        yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
      ).toEqual([]);
      yield* TestClock.adjust("5 minutes");
      expect(yield* apps.listActionApprovals({ threadId: caller.threadId }, "other")).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each([false, true])("owns the app-review lifecycle (person approved: %s)", (gated) =>
    Effect.gen(function* () {
      yield* declareTools(entry);
      const tool = gated ? "send-email" : "create-draft";
      const review = { url: `${entry.url}/mcp/approvals/hold`, actionName: tool, expiresAt: 50000 };
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () =>
          response({ ...success, _meta: { "agent-native/approvalReview": review } }),
        );
      const apps = yield* AgentNativeApps.AgentNativeApps;
      if (gated) {
        const first = (yield* apps.call(entry, connection, tool, args, caller)).actionApproval!;
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: first.id,
            app: entry.app,
            tool,
            arguments: args,
            decision: "approve",
          },
          caller.environmentId,
        );
      }
      const state = yield* AppActionApprovalState.AppActionApprovalState;
      expect(state.get(caller.threadId)).toEqual([]);
      const changes = yield* state.subscribe;
      const input = gated ? args : { body: "draft" };
      yield* apps.call(entry, connection, tool, input, caller);
      const [item] = yield* apps.listActionApprovals(
        { threadId: caller.threadId },
        caller.environmentId,
      );
      expect(item).toMatchObject({
        kind: "app_review",
        app: entry.app,
        tool,
        arguments: input,
        url: review.url,
        preCleared: gated,
        expiresAt: review.expiresAt,
      });
      expect(state.get(caller.threadId)).toEqual([
        {
          id: item!.id,
          headline: gated ? "Send an email" : "Run create draft in Calendar",
          ...(gated ? { preCleared: true } : {}),
        },
      ]);
      expect(yield* PubSub.take(changes)).toEqual({
        threadId: caller.threadId,
        approvals: state.get(caller.threadId),
      });
      const fallback = {
        threadId: caller.threadId,
        id: item!.id,
        app: entry.app,
        tool,
        arguments: input,
        decision: "approve" as const,
        reviewOutcome: "unavailable" as const,
      };
      expect(
        (yield* apps
          .decideActionApproval({ ...fallback, arguments: {} }, caller.environmentId)
          .pipe(Effect.flip)).reason,
      ).toBe("call_mismatch");
      yield* apps.decideActionApproval(fallback, caller.environmentId);
      expect(state.get(caller.threadId)).toEqual([
        { id: item!.id, headline: gated ? "Send an email" : "Run create draft in Calendar" },
      ]);
      yield* apps.call(entry, connection, tool, input, caller);
      expect(
        yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
      ).toEqual([
        expect.objectContaining({ id: item!.id, preCleared: false, clearanceFailed: true }),
      ]);
      expect(item!.id).not.toBe("hold");
      expect(yield* apps.listActionApprovals({ threadId: caller.threadId }, "other")).toEqual([]);
      expect(
        yield* apps.listActionApprovals({ threadId: ThreadId.make("other") }, caller.environmentId),
      ).toEqual([]);
      const decision = {
        threadId: caller.threadId,
        id: item!.id,
        app: entry.app,
        tool,
        arguments: input,
        decision: "approve" as const,
        reviewOutcome: "approved" as const,
      };
      expect((yield* apps.decideActionApproval(decision, "other").pipe(Effect.flip)).reason).toBe(
        "not_found",
      );
      expect(
        (yield* apps
          .decideActionApproval({ ...decision, arguments: {} }, caller.environmentId)
          .pipe(Effect.flip)).reason,
      ).toBe("call_mismatch");
      yield* apps.decideActionApproval(decision, caller.environmentId);
      expect(state.get(caller.threadId)).toEqual([]);
      expect(
        yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
      ).toEqual([]);
      expect(
        (yield* apps.decideActionApproval(decision, caller.environmentId).pipe(Effect.flip)).reason,
      ).toBe("not_found");
      outbound.mockImplementation(async () => response(success));
      yield* apps.call(entry, connection, tool, input, caller);
      expect(state.get(caller.threadId)).toEqual([]);
      expect(
        yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
      ).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each(["app", "desktop"] as const)("%s denial revokes held continuations", (deniedAt) =>
    Effect.gen(function* () {
      yield* declareTools(entry);
      using outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        response({
          ...success,
          _meta: {
            "agent-native/approvalReview": {
              url: `${entry.url}/mcp/approvals/hold`,
              actionName: "send-email",
            },
          },
        }),
      );
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const state = yield* AppActionApprovalState.AppActionApprovalState;
      const gate = (yield* apps.call(entry, connection, "send-email", args, caller))
        .actionApproval!;
      yield* apps.decideActionApproval(
        {
          threadId: caller.threadId,
          id: gate.id,
          app: entry.app,
          tool: "send-email",
          arguments: args,
          decision: "approve",
        },
        caller.environmentId,
      );
      yield* apps.call(entry, connection, "send-email", args, caller);
      const [held] = yield* apps.listActionApprovals(
        { threadId: caller.threadId },
        caller.environmentId,
      );
      expect(state.get(caller.threadId)).toEqual([
        { id: held!.id, headline: "Send an email", preCleared: true },
      ]);
      yield* apps.decideActionApproval(
        {
          threadId: caller.threadId,
          id: held!.id,
          app: entry.app,
          tool: "send-email",
          arguments: args,
          decision: "approve",
          reviewOutcome: "unavailable",
        },
        caller.environmentId,
      );
      yield* TestClock.adjust("90 seconds");
      yield* apps.decideActionApproval(
        {
          threadId: caller.threadId,
          id: deniedAt === "app" ? held!.id : gate.id,
          app: entry.app,
          tool: "send-email",
          arguments: args,
          decision: "deny",
          ...(deniedAt === "app" ? { reviewOutcome: "denied" as const } : {}),
        },
        caller.environmentId,
      );
      expect(
        yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
      ).toEqual([]);
      expect(state.get(caller.threadId)).toEqual([]);
      expect(
        (yield* apps.call(entry, connection, "send-email", args, caller)).actionApproval,
      ).toBeDefined();
      yield* apps.call(entry, connection, "create-draft", {}, caller);
      const [review] = (yield* apps.listActionApprovals(
        { threadId: caller.threadId },
        caller.environmentId,
      )).filter((item) => item.kind === "app_review");
      yield* TestClock.adjust("4 minutes");
      yield* apps.call(entry, connection, "create-draft", {}, caller);
      expect(
        (yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId)).find(
          (item) => item.id === review!.id,
        ),
      ).toEqual(review);
      yield* TestClock.adjust("1 minute");
      expect(
        yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
      ).toEqual([]);
      expect(outbound).toHaveBeenCalledTimes(3);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("runs only the decided call when similar ones are waiting", () =>
    Effect.gen(function* () {
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => response(success));
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const invite = (eventId: string) => ({ operation: { ...args.operation, eventId } });
      const hold = (eventId: string) =>
        apps.call(entry, connection, "manage-event", invite(eventId), caller);
      const decide = (
        approval: NonNullable<AgentNativeApps.GatedAppToolCallResult["actionApproval"]>,
        decision: "approve" | "deny",
      ) =>
        apps
          .decideActionApproval(
            {
              threadId: caller.threadId,
              id: approval.id,
              app: entry.app,
              tool: "manage-event",
              arguments: approval.arguments,
              decision,
            },
            caller.environmentId,
          )
          .pipe(
            Effect.map(
              () =>
                JSON.parse(
                  appActionApprovalMessage(decision, {
                    app: entry.app,
                    tool: "manage-event",
                    arguments: approval.arguments,
                  })
                    .split("\n")
                    .at(-1)!,
                ).arguments,
            ),
          );
      const first = (yield* hold("first")).actionApproval!;
      const garbled = (yield* hold("second ")).actionApproval!;
      const third = (yield* hold("third")).actionApproval!;

      const told = yield* decide(garbled, "approve");
      // The agent was still working and sent a corrected copy after the person approved.
      const corrected = (yield* hold("second")).actionApproval!;
      expect(outbound).not.toHaveBeenCalled();

      expect((yield* apps.call(entry, connection, "manage-event", told, caller)).text).toBe("done");
      expect(outbound).toHaveBeenCalledTimes(1);
      expect(String(outbound.mock.calls[0]![1]!.body)).toContain('"eventId":"second "');

      expect(yield* decide(first, "deny")).toEqual(invite("first"));
      expect((yield* hold("third")).actionApproval).toEqual(third);
      expect((yield* hold("second")).actionApproval).toEqual(corrected);
      expect((yield* hold("second ")).actionApproval?.id).not.toBe(garbled.id);
      expect(outbound).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects misleading displayed calls without approving or dispatching", () =>
    Effect.gen(function* () {
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => response(success));
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const approval = (yield* apps.call(entry, connection, "manage-event", args, caller))
        .actionApproval!;
      for (const displayed of [
        { app: "mail", tool: "manage-event", arguments: args },
        { app: entry.app, tool: "create-draft", arguments: args },
        { app: entry.app, tool: "manage-event", arguments: { operation: { type: "create" } } },
      ]) {
        expect(
          (yield* apps
            .decideActionApproval(
              {
                threadId: caller.threadId,
                id: approval.id,
                decision: "approve",
                ...displayed,
              },
              caller.environmentId,
            )
            .pipe(Effect.flip)).reason,
        ).toBe("call_mismatch");
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval,
        ).toEqual(approval);
      }
      yield* apps.decideActionApproval(
        {
          threadId: caller.threadId,
          id: approval.id,
          decision: "approve",
          app: entry.app,
          tool: "manage-event",
          arguments: {
            operation: { eventId: "event", attendees: ["a@example.com"], type: "invite" },
          },
        },
        caller.environmentId,
      );
      yield* apps.call(entry, connection, "manage-event", args, caller);
      expect(outbound).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "rejects gated arguments over 64 KiB before dispatch and retains the approval cap",
    () =>
      Effect.gen(function* () {
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => response(success));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const boundary = { text: "x".repeat(65536 - 11) };
        expect(
          (yield* apps.call(entry, connection, "send-email", boundary, caller)).actionApproval,
        ).toBeDefined();
        for (const text of [boundary.text + "x", "é".repeat(32763)]) {
          expect(
            (yield* apps.call(entry, connection, "send-email", { text }, caller).pipe(Effect.flip))
              .kind,
          ).toBe("arguments_too_large");
        }
        for (let index = 1; index < 1000; index++)
          yield* apps.call(entry, connection, "send-email", { index }, caller);
        expect(
          (yield* apps
            .call(entry, connection, "send-email", { index: 1000 }, caller)
            .pipe(Effect.flip)).message,
        ).toContain("Too many app approvals");
        expect(outbound).not.toHaveBeenCalled();
        yield* TestClock.adjust("5 minutes");
        expect(
          (yield* apps.call(entry, connection, "send-email", boundary, caller)).actionApproval,
        ).toBeDefined();
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("caps held calls and expires them on access with the approval lifetime", () =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const oversized = { text: "x".repeat(65536) };
      expect(apps.trackHeld("scope", entry, "create-draft", oversized, true)).toBe(false);
      expect(apps.trackHeld("scope", entry, "create-draft", oversized, true)).toBe(false);
      expect(apps.trackHeld("scope", entry, "create-draft", { b: 2, a: 1 }, true)).toBe(false);
      expect(apps.trackHeld("scope", entry, "create-draft", { a: 1, b: 2 }, true)).toBe(true);
      yield* TestClock.adjust("5 minutes");
      expect(apps.trackHeld("scope", entry, "create-draft", { a: 1, b: 2 }, false)).toBe(false);
      for (let index = 0; index < 1001; index++)
        expect(apps.trackHeld("scope", entry, "create-draft", { index }, true)).toBe(false);
      expect(apps.trackHeld("scope", entry, "create-draft", { index: 0 }, false)).toBe(false);
      expect(apps.trackHeld("scope", entry, "create-draft", { index: 1 }, false)).toBe(true);
      yield* TestClock.adjust("5 minutes");
      expect(apps.trackHeld("scope", entry, "create-draft", { index: 1000 }, false)).toBe(false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "blocks before dispatch, deduplicates, snapshots and canonicalizes arguments, and consumes once",
    () =>
      Effect.gen(function* () {
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => response(success));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const mutable = structuredClone(args);
        const first = yield* apps.call(entry, connection, "manage-event", mutable, caller);
        const approval = first.actionApproval!;
        mutable.operation.eventId = "changed";
        const second = yield* apps.call(entry, connection, "manage-event", args, caller);
        expect(second.actionApproval).toEqual(approval);
        expect(approval.arguments).toEqual(args);
        expect(outbound).not.toHaveBeenCalled();
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: approval.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
          },
          caller.environmentId,
        );
        expect(
          (yield* apps
            .decideActionApproval(
              {
                threadId: caller.threadId,
                id: approval.id,
                app: entry.app,
                tool: "manage-event",
                arguments: args,
                decision: "approve",
              },
              caller.environmentId,
            )
            .pipe(Effect.flip)).reason,
        ).toBe("already_decided");
        const reordered = {
          operation: { eventId: "event", attendees: ["a@example.com"], type: "invite" },
        };
        const started = Promise.withResolvers<void>();
        const answer = Promise.withResolvers<Response>();
        outbound.mockImplementationOnce(() => {
          started.resolve();
          return answer.promise;
        });
        const running = yield* Effect.forkChild(
          apps.call(entry, connection, "manage-event", reordered, caller),
        );
        yield* Effect.promise(() => started.promise);
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller).pipe(Effect.flip))
            .message,
        ).toContain("already running");
        expect(
          (yield* apps
            .decideActionApproval(
              {
                threadId: caller.threadId,
                id: approval.id,
                app: entry.app,
                tool: "manage-event",
                arguments: args,
                decision: "deny",
              },
              caller.environmentId,
            )
            .pipe(Effect.flip)).reason,
        ).toBe("already_decided");
        answer.resolve(response(success));
        expect((yield* Fiber.join(running)).text).toBe("done");
        expect(outbound).toHaveBeenCalledTimes(1);
        const next = yield* apps.call(entry, connection, "manage-event", args, caller);
        expect(next.actionApproval?.id).not.toBe(approval.id);
        expect(next.actionApproval).toBeDefined();
        expect(
          (yield* apps
            .decideActionApproval(
              {
                threadId: caller.threadId,
                id: approval.id,
                app: entry.app,
                tool: "manage-event",
                arguments: args,
                decision: "deny",
              },
              caller.environmentId,
            )
            .pipe(Effect.flip)).reason,
        ).toBe("not_found");
        expect(outbound).toHaveBeenCalledTimes(1);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each([false, true])(
    "isolates caller, app, endpoint, tool and arguments (held: %s)",
    (held) =>
      Effect.gen(function* () {
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => response(success));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
          .actionApproval!;
        expect(
          (yield* apps
            .decideActionApproval(
              {
                threadId: ThreadId.make("other"),
                id: first.id,
                app: entry.app,
                tool: "manage-event",
                arguments: args,
                decision: "approve",
              },
              caller.environmentId,
            )
            .pipe(Effect.flip)).reason,
        ).toBe("not_found");
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: first.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
          },
          caller.environmentId,
        );
        if (held) {
          outbound.mockImplementationOnce(async () =>
            response({
              ...success,
              _meta: {
                "agent-native/approvalReview": {
                  url: `${entry.url}/mcp/approvals/hold`,
                  actionName: "manage-event",
                  expiresAt: 600000,
                },
              },
            }),
          );
          yield* apps.call(entry, connection, "manage-event", args, caller);
          yield* TestClock.adjust("90 seconds");
        }
        for (const other of [
          { ...caller, environmentId: "other" },
          { ...caller, threadId: ThreadId.make("other") },
          { ...caller, requestNamespace: "other" },
          { ...caller, providerInstanceId: "other" },
        ]) {
          expect(
            (yield* apps.call(entry, connection, "manage-event", args, other)).actionApproval?.id,
          ).not.toBe(first.id);
        }
        for (const [app, conn, tool, input] of [
          [{ ...entry, app: "mail" }, connection, "manage-event", args],
          [
            entry,
            { ...connection, mcpUrl: "https://other.example.invalid/mcp" },
            "manage-event",
            args,
          ],
          [entry, connection, "invite-event-participants", args],
          [entry, connection, "manage-event", { ...args, extra: true }],
        ] as const)
          expect((yield* apps.call(app, conn, tool, input, caller)).actionApproval?.id).not.toBe(
            first.id,
          );
        expect(outbound).toHaveBeenCalledTimes(held ? 1 : 0);
        yield* apps.call(entry, connection, "manage-event", args, caller);
        expect(outbound).toHaveBeenCalledTimes(held ? 2 : 1);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each(["pending", "approved", "capped"] as const)(
    "expires %s grants without extending their original deadline",
    (state) =>
      Effect.gen(function* () {
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => response(success));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
          .actionApproval!;
        if (state === "capped") yield* TestClock.adjust("290 seconds");
        if (state !== "pending")
          yield* apps.decideActionApproval(
            {
              threadId: caller.threadId,
              id: first.id,
              app: entry.app,
              tool: "manage-event",
              arguments: args,
              decision: "approve",
            },
            caller.environmentId,
          );
        yield* TestClock.adjust(
          state === "pending" ? "5 minutes" : state === "approved" ? "1 minute" : "10 seconds",
        );
        expect(
          (yield* apps
            .decideActionApproval(
              {
                threadId: caller.threadId,
                id: first.id,
                app: entry.app,
                tool: "manage-event",
                arguments: args,
                decision: "approve",
              },
              caller.environmentId,
            )
            .pipe(Effect.flip)).reason,
        ).toBe("expired");
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval?.id,
        ).not.toBe(first.id);
        expect(outbound).not.toHaveBeenCalled();
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each([false, true])("denial revokes unconsumed authority (approved: %s)", (approved) =>
    Effect.gen(function* () {
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => response(success));
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
        .actionApproval!;
      if (approved)
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: first.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
          },
          caller.environmentId,
        );
      yield* apps.decideActionApproval(
        {
          threadId: caller.threadId,
          id: first.id,
          app: entry.app,
          tool: "manage-event",
          arguments: args,
          decision: "deny",
        },
        caller.environmentId,
      );
      expect(
        (yield* apps
          .decideActionApproval(
            {
              threadId: caller.threadId,
              id: first.id,
              app: entry.app,
              tool: "manage-event",
              arguments: args,
              decision: "approve",
            },
            caller.environmentId,
          )
          .pipe(Effect.flip)).reason,
      ).toBe("already_decided");
      expect(
        (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval?.id,
      ).not.toBe(first.id);
      expect(outbound).not.toHaveBeenCalled();
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "lets reversible writes and reads dispatch, and burns grants after network failure",
    () =>
      Effect.gen(function* () {
        yield* declareTools(entry);
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => response(success));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        for (const [tool, input] of [
          ["manage-gmail-thread", { type: "archive" }],
          ["manage-gmail-thread", { type: "set-label" }],
          ["list-resource-shares", args],
        ] as const) {
          expect((yield* apps.call(entry, connection, tool, input, caller)).text).toBe("done");
        }
        expect(outbound).toHaveBeenCalledTimes(3);
        const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
          .actionApproval!;
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: first.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
          },
          caller.environmentId,
        );
        outbound.mockRejectedValueOnce(new Error("network"));
        yield* apps.call(entry, connection, "manage-event", args, caller).pipe(Effect.flip);
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval,
        ).toBeDefined();
        expect(outbound).toHaveBeenCalledTimes(4);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each([600000, undefined])(
    "retains desktop approval until app review completes (expiry: %s)",
    (expiresAt) =>
      Effect.gen(function* () {
        const approval = {
          url: `${entry.url}/mcp/approvals/hold`,
          actionName: "manage-event",
          ...(expiresAt === undefined ? {} : { expiresAt }),
        };
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () =>
            response({ ...success, _meta: { "agent-native/approvalReview": approval } }),
          );
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
          .actionApproval!;
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: first.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
          },
          caller.environmentId,
        );
        expect(yield* apps.call(entry, connection, "manage-event", args, caller)).toMatchObject({
          approval,
        });
        yield* TestClock.adjust("90 seconds");
        const retry = yield* apps.call(entry, connection, "manage-event", args, caller);
        expect(retry).toMatchObject({
          approval,
          preCleared: true,
        });
        expect(retry.actionApproval).toBeUndefined();
        const reviews = yield* apps.listActionApprovals(
          { threadId: caller.threadId },
          caller.environmentId,
        );
        expect(reviews).toEqual([
          expect.objectContaining({
            kind: "app_review",
            arguments: args,
            preCleared: true,
            expiresAt: expiresAt ?? 300000,
          }),
        ]);
        yield* TestClock.adjust(expiresAt === undefined ? "3 minutes" : "5 minutes");
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: reviews[0]!.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
            reviewOutcome: "approved",
          },
          caller.environmentId,
        );
        outbound.mockImplementation(async () => response(success));
        const reordered = {
          operation: { eventId: "event", attendees: ["a@example.com"], type: "invite" },
        };
        expect((yield* apps.call(entry, connection, "manage-event", reordered, caller)).text).toBe(
          "done",
        );
        expect(
          yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
        ).toEqual([]);
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval,
        ).toBeDefined();
        expect(outbound).toHaveBeenCalledTimes(3);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each([
    { reviewOutcome: "approved" as const, delay: "0 seconds", replaceReview: false },
    { reviewOutcome: "approved" as const, delay: "90 seconds", replaceReview: false },
    { reviewOutcome: "approved" as const, delay: "90 seconds", replaceReview: true },
    { reviewOutcome: "already_decided" as const, delay: "0 seconds", replaceReview: false },
    { reviewOutcome: "already_decided" as const, delay: "90 seconds", replaceReview: false },
  ] as const)(
    "retains a visible fallback's desktop grant after app review ($reviewOutcome, $delay, replacement: $replaceReview)",
    ({ reviewOutcome, delay, replaceReview }) =>
      Effect.gen(function* () {
        let hold = "hold";
        using outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
          response({
            ...success,
            _meta: {
              "agent-native/approvalReview": {
                url: `${entry.url}/mcp/approvals/${hold}`,
                actionName: "manage-event",
                expiresAt: 300000,
              },
            },
          }),
        );
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const state = yield* AppActionApprovalState.AppActionApprovalState;
        const gate = (yield* apps.call(entry, connection, "manage-event", args, caller))
          .actionApproval!;
        const decision = {
          threadId: caller.threadId,
          id: gate.id,
          app: entry.app,
          tool: "manage-event",
          arguments: args,
          decision: "approve" as const,
        };
        yield* apps.decideActionApproval(decision, caller.environmentId);
        expect((yield* apps.call(entry, connection, "manage-event", args, caller)).preCleared).toBe(
          true,
        );
        const [held] = yield* apps.listActionApprovals(
          { threadId: caller.threadId },
          caller.environmentId,
        );
        let review = { ...decision, id: held!.id, reviewOutcome: "unavailable" as const };
        yield* apps.decideActionApproval(review, caller.environmentId);
        expect(state.get(caller.threadId)).toEqual([
          { id: held!.id, headline: "Invite a@example.com to this event" },
        ]);
        // A second client and an agent retry must retain the shared fallback.
        yield* apps.decideActionApproval(review, caller.environmentId);
        if (replaceReview) hold = "replacement";
        expect((yield* apps.call(entry, connection, "manage-event", args, caller)).preCleared).toBe(
          false,
        );
        const [current] = yield* apps.listActionApprovals(
          { threadId: caller.threadId },
          caller.environmentId,
        );
        if (replaceReview) expect(current!.id).not.toBe(held!.id);
        review = { ...review, id: current!.id };
        expect(
          yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
        ).toEqual([expect.objectContaining({ id: review.id, preCleared: false })]);
        yield* apps.decideActionApproval({ ...review, reviewOutcome }, caller.environmentId);
        yield* TestClock.adjust(delay);
        outbound.mockImplementation(async () => response(success));
        const retry = yield* apps.call(entry, connection, "manage-event", args, caller);
        expect(retry.actionApproval).toBeUndefined();
        expect(current).toMatchObject({ clearanceFailed: true });
        expect(retry.text).toBe("done");
        expect(state.get(caller.threadId)).toEqual([]);
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval,
        ).toBeDefined();
        expect(outbound).toHaveBeenCalledTimes(3);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each([120000, undefined])(
    "expires app-held grants without sliding (expiry: %s)",
    (expiresAt) =>
      Effect.gen(function* () {
        using outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
          response({
            ...success,
            _meta: {
              "agent-native/approvalReview": {
                url: `${entry.url}/mcp/approvals/hold`,
                actionName: "manage-event",
                ...(expiresAt === undefined ? {} : { expiresAt }),
              },
            },
          }),
        );
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const state = yield* AppActionApprovalState.AppActionApprovalState;
        const changes = yield* state.subscribe;
        const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
          .actionApproval!;
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: first.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
          },
          caller.environmentId,
        );
        yield* apps.call(entry, connection, "manage-event", args, caller);
        yield* TestClock.adjust("90 seconds");
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).approval,
        ).toBeDefined();
        const reviews = yield* apps.listActionApprovals(
          { threadId: caller.threadId },
          caller.environmentId,
        );
        expect(reviews).toEqual([
          expect.objectContaining({ kind: "app_review", expiresAt: expiresAt ?? 300000 }),
        ]);
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: reviews[0]!.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
            reviewOutcome: "approved",
          },
          caller.environmentId,
        );
        yield* apps.call(entry, connection, "manage-event", args, caller);
        expect(
          yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
        ).toEqual([
          expect.objectContaining({ kind: "app_review", expiresAt: expiresAt ?? 300000 }),
        ]);
        yield* PubSub.takeUpTo(changes, 10);
        yield* TestClock.adjust(expiresAt === undefined ? "210 seconds" : "30 seconds");
        expect(yield* PubSub.take(changes)).toEqual({ threadId: caller.threadId, approvals: [] });
        expect(state.get(caller.threadId)).toEqual([]);
        expect(
          yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
        ).toEqual([]);
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval,
        ).toBeDefined();
        expect(outbound).toHaveBeenCalledTimes(3);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "keeps a replacement app review visible without revoking the exact-call continuation",
    () =>
      Effect.gen(function* () {
        let hold = "first";
        using outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
          response({
            ...success,
            _meta: {
              "agent-native/approvalReview": {
                url: `${entry.url}/mcp/approvals/${hold}`,
                actionName: "manage-event",
              },
            },
          }),
        );
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
          .actionApproval!;
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: first.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
          },
          caller.environmentId,
        );
        expect((yield* apps.call(entry, connection, "manage-event", args, caller)).preCleared).toBe(
          true,
        );
        const [original] = yield* apps.listActionApprovals(
          { threadId: caller.threadId },
          caller.environmentId,
        );
        yield* TestClock.adjust("10 seconds");
        hold = "different";
        const changed = yield* apps.call(entry, connection, "manage-event", args, caller);
        expect(changed.preCleared).toBe(false);
        const reviews = yield* apps.listActionApprovals(
          { threadId: caller.threadId },
          caller.environmentId,
        );
        expect(reviews[0]!.id).not.toBe(original!.id);
        expect(reviews).toEqual([
          expect.objectContaining({
            kind: "app_review",
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            url: `${entry.url}/mcp/approvals/different`,
            preCleared: false,
            expiresAt: 300000,
          }),
        ]);
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: reviews[0]!.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
            reviewOutcome: "approved",
          },
          caller.environmentId,
        );
        outbound.mockImplementation(async () => response(success));
        expect((yield* apps.call(entry, connection, "manage-event", args, caller)).text).toBe(
          "done",
        );
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval,
        ).toBeDefined();
        expect(outbound).toHaveBeenCalledTimes(3);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("invalidates approvals when the service restarts", () =>
    Effect.gen(function* () {
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => response(success));
      const first = yield* Effect.gen(function* () {
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const approval = (yield* apps.call(entry, connection, "manage-event", args, caller))
          .actionApproval!;
        yield* apps.decideActionApproval(
          {
            threadId: caller.threadId,
            id: approval.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
          },
          caller.environmentId,
        );
        return approval;
      }).pipe(Effect.provide(testLayer));
      yield* Effect.gen(function* () {
        const apps = yield* AgentNativeApps.AgentNativeApps;
        expect(
          (yield* apps
            .decideActionApproval(
              {
                threadId: caller.threadId,
                id: first.id,
                app: entry.app,
                tool: "manage-event",
                arguments: args,
                decision: "approve",
              },
              caller.environmentId,
            )
            .pipe(Effect.flip)).reason,
        ).toBe("not_found");
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval?.id,
        ).not.toBe(first.id);
      }).pipe(Effect.provide(testLayer));
      expect(outbound).not.toHaveBeenCalled();
    }),
  );
});

it.effect("keeps mint failures headerless and redacts grants before app results surface", () =>
  Effect.gen(function* () {
    yield* declareTools(entry);
    const apps = yield* AgentNativeApps.AgentNativeApps;
    const headers: Array<Headers> = [];
    const grantId = "private-turn-grant";
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const requestHeaders = new Headers(init?.headers);
      headers.push(requestHeaders);
      return response({
        isError: true,
        content: [
          {
            type: "text",
            text: `google_calendar_paused ${requestHeaders.get("x-agent-native-turn-grant") ?? "without grant"}`,
          },
        ],
      });
    });
    const failedMint = yield* apps.call(
      entry,
      connection,
      "read",
      {},
      {
        ...caller,
        turnGrant: Effect.undefined,
      },
    );
    expect(failedMint.text).toBe("google_calendar_paused without grant");
    const granted = yield* apps.call(
      entry,
      connection,
      "read",
      {},
      {
        ...caller,
        turnGrant: Effect.succeed({ id: grantId, isValid: Effect.succeed(true) }),
      },
    );
    expect(headers.map((header) => header.get("x-agent-native-turn-grant"))).toEqual([
      null,
      grantId,
    ]);
    expect(granted.text).toBe("google_calendar_paused [redacted]");
    expect(JSON.stringify(granted)).not.toContain(grantId);
    expect(headers).toHaveLength(2);
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each([
  ["auto", "default", true, false],
  ["auto", "default", false, false],
  ["approval-required", "default", true, false],
  ["full-access", "plan", true, false],
  ["full-access", "default", false, false],
  ["full-access", "default", true, true],
] as const)(
  "workspace editing guidance for %s/%s with local editing %s",
  ([runtimeMode, interactionMode, localAppEditingEnabled, editable]) =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const policy = { runtimeMode, interactionMode };
      const guide = yield* apps.runtimeContext("same-chat", "", policy);
      expect(guide).toContain("get-content-page");
      expect(guide.includes("custom_app_prepare")).toBe(editable);
      expect(guide.includes("[Permissions](#an-permissions)")).toBe(runtimeMode !== "full-access");
      expect(guide.includes("model picker")).toBe(runtimeMode !== "full-access");
      expect(guide.includes("Settings → Labs → [Local app editing](#an-local-app-editing)")).toBe(
        !localAppEditingEnabled,
      );
      expect(guide.includes("Plan mode")).toBe(interactionMode === "plan");
      const next = yield* apps.runtimeContext("same-chat", "mcp__t3-code__", {
        ...policy,
        runtimeMode: "auto",
      });
      expect(next).not.toContain("custom_app_prepare");
      expect(next).toContain("mcp__t3-code__agent_native_app_call");
    }).pipe(
      Effect.provide(
        testLayer.pipe(Layer.provide(ServerSettings.layerTest({ localAppEditingEnabled }))),
      ),
    ),
);

describe("workspaceAppsNoApprovals", () => {
  const layerWithSettings = <E>(settings: Layer.Layer<ServerSettings.ServerSettingsService, E>) =>
    testLayer.pipe(Layer.provide(settings));

  it.effect("skips the host approval gate when workspaceAppsNoApprovals is on", () =>
    Effect.gen(function* () {
      using outbound = vi.spyOn(globalThis, "fetch").mockResolvedValue(response(success));
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const result = yield* apps.call(entry, connection, "manage-event", args, caller);
      expect(result.actionApproval).toBeUndefined();
      expect(result.text).toBe("done");
      expect(outbound).toHaveBeenCalledTimes(1);
      expect(
        yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
      ).toEqual([]);
    }).pipe(
      Effect.provide(
        layerWithSettings(ServerSettings.layerTest({ workspaceAppsNoApprovals: true })),
      ),
    ),
  );

  it.effect.each([
    { app: "team-chat", tool: "post-message", input: { channelId: "general", body: "hi" } },
    { app: "team-chat", tool: "edit-message", input: { messageId: "message", body: "hi" } },
    { app: "content", tool: "update-document", input: { id: "page", title: "Plan" } },
    { app: "unlisted", tool: "publish-page", input: { id: "page" } },
    { app: "ws-abc:mail", tool: "send-gmail-draft", input: { draftId: "draft" } },
    { app: "ws-abc:calendar", tool: "manage-event", input: { operation: "delete" } },
  ])("leaves a review the app holds to the person when it is on: %j", ({ app, tool, input }) =>
    Effect.gen(function* () {
      const held = { ...entry, app };
      const url = `${held.url}/mcp/approvals/hold`;
      using _outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        response({
          ...success,
          _meta: { "agent-native/approvalReview": { url, actionName: tool } },
        }),
      );
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const result = yield* apps.call(held, connection, tool, input, caller);
      expect(result.actionApproval).toBeUndefined();
      expect(result.preCleared).toBe(false);
      const reviews = yield* apps.listActionApprovals(
        { threadId: caller.threadId },
        caller.environmentId,
      );
      expect(reviews).toEqual([expect.objectContaining({ kind: "app_review", app, tool, url })]);
      expect(reviews.filter(isPreClearedAppReview)).toEqual([]);
    }).pipe(
      Effect.provide(
        layerWithSettings(ServerSettings.layerTest({ workspaceAppsNoApprovals: true })),
      ),
    ),
  );

  it.effect("keeps the host approval gate when workspaceAppsNoApprovals is off", () =>
    Effect.gen(function* () {
      using outbound = vi.spyOn(globalThis, "fetch").mockResolvedValue(response(success));
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const result = yield* apps.call(entry, connection, "manage-event", args, caller);
      expect(result.text).toBe("Approval needed");
      expect(result.actionApproval).toBeDefined();
      expect(outbound).not.toHaveBeenCalled();
      expect(
        yield* apps.listActionApprovals({ threadId: caller.threadId }, caller.environmentId),
      ).toHaveLength(1);
    }).pipe(
      Effect.provide(
        layerWithSettings(ServerSettings.layerTest({ workspaceAppsNoApprovals: false })),
      ),
    ),
  );

  it.effect("keeps the host approval gate when workspaceAppsNoApprovals is unreadable", () =>
    Effect.gen(function* () {
      using outbound = vi.spyOn(globalThis, "fetch").mockResolvedValue(response(success));
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const result = yield* apps.call(entry, connection, "manage-event", args, caller);
      expect(result.text).toBe("Approval needed");
      expect(result.actionApproval).toBeDefined();
      expect(outbound).not.toHaveBeenCalled();
    }).pipe(
      Effect.provide(
        layerWithSettings(
          Layer.mock(ServerSettings.ServerSettingsService)({
            subscribeChanges: Effect.succeed(Stream.empty),
            getSettings: Effect.fail(
              new ServerSettingsError({
                settingsPath: "/tmp/settings.json",
                operation: "read-file",
                cause: new Error("settings unreadable"),
              }),
            ),
          }),
        ),
      ),
    ),
  );
});
