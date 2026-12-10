import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { AgentNativeApps } from "../agentNativeApps/AgentNativeApps.ts";
import { readAlwaysOnConnections } from "./connections.ts";

it.effect("uses the app account APIs for onboarding and Assistant suggestions", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const apps = Layer.mock(AgentNativeApps)({
      list: () => [],
      findPane: () => undefined,
      lastTools: () => undefined,
      markRead: () => false,
      trackHeld: () => false,
      find: (app) => ({
        app,
        name: app,
        profileId: app,
        url: "https://example.com",
        mcpUrl: "https://example.com/mcp",
      }),
      storedConnection: (entry) =>
        Effect.succeed(
          entry.app === "team-chat"
            ? Option.none()
            : Option.some({ mcpUrl: entry.mcpUrl, headers: {} }),
        ),
      call: (entry, _connection, tool) =>
        Effect.sync(() => {
          calls.push(`${entry.app}:${tool}`);
          const response: Record<string, unknown> = {
            mail: { accounts: [{ status: "needs_reauth" }, { status: "connected" }] },
            calendar: { status: "checking" },
            content: { readiness: "reconnect" },
            merge: { repos: [], work: [], feed: [], pollSeconds: 60 },
          };
          return { isError: false, text: "", structured: response[entry.app] };
        }),
    });
    const result = yield* readAlwaysOnConnections("local", true).pipe(Effect.provide(apps));

    expect(result).toEqual({
      mail: "connected",
      calendar: "syncing",
      content: "reconnect",
      slack: "not_connected",
      github: "connected",
    });
    expect(calls.toSorted()).toEqual([
      "calendar:get-google-calendar-connection",
      "content:get-notion-sync-connection",
      "mail:get-mail-connection-state",
      "merge:get-dashboard",
    ]);

    calls.length = 0;
    const assistant = yield* readAlwaysOnConnections("local").pipe(Effect.provide(apps));
    expect(assistant).toEqual({ mail: "connected", calendar: "syncing" });
    expect(calls.toSorted()).toEqual([
      "calendar:get-google-calendar-connection",
      "mail:get-mail-connection-state",
    ]);
  }),
);
