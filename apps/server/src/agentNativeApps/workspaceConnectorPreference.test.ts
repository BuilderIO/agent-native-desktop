import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as AgentNativeApps from "./AgentNativeApps.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  codexConnectorOverrides,
  makeWorkspaceConnectorPreference,
  workspaceConnectorPreference,
} from "./workspaceConnectorPreference.ts";

const connectors = [
  { id: "account-mail-id", name: "Gmail" },
  { id: "account-calendar-id", name: "Google Calendar" },
  { id: "drive-id", name: "Google Drive" },
  { id: "github-id", name: "GitHub" },
];

describe("workspace connector preference", () => {
  it.each([
    {
      apps: ["mail", "calendar"],
      enabled: true,
      expected: {
        "apps.account-mail-id.enabled": false,
        "apps.account-calendar-id.enabled": false,
      },
    },
    { apps: ["mail"], enabled: true, expected: { "apps.account-mail-id.enabled": false } },
    { apps: ["calendar"], enabled: true, expected: { "apps.account-calendar-id.enabled": false } },
    { apps: [], enabled: true, expected: {} },
    { apps: ["mail", "calendar"], enabled: false, expected: {} },
    { apps: ["Mail", "Calendar", "gmail"], enabled: true, expected: {} },
  ])("uses stable app identities: $apps, enabled=$enabled", ({ apps, enabled, expected }) => {
    const preference = workspaceConnectorPreference(
      apps.map((app) => ({ app })),
      enabled,
    );
    expect(codexConnectorOverrides(preference, connectors)).toEqual(expected);
    expect(preference.map((connector) => connector.claudeTool)).toEqual(
      Object.keys(expected).map((key) =>
        key.includes("mail-id") ? "mcp__claude_ai_Gmail__*" : "mcp__claude_ai_Google_Calendar__*",
      ),
    );
    expect(codexConnectorOverrides(preference, [])).toEqual({});
  });

  it.effect("reads the app inventory and follows setting changes", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const read = yield* makeWorkspaceConnectorPreference();
      expect((yield* read).map((connector) => connector.app)).toEqual(["mail", "calendar"]);
      yield* settings.updateSettings({ preferWorkspaceMailAndCalendar: false });
      expect(yield* read).toEqual([]);
      yield* settings.updateSettings({ preferWorkspaceMailAndCalendar: true });
      expect((yield* read).map((connector) => connector.app)).toEqual(["mail", "calendar"]);
    }).pipe(
      Effect.provide(
        Layer.merge(
          ServerSettings.layerTest(),
          Layer.mock(AgentNativeApps.AgentNativeApps)({
            find: () => undefined,
            findPane: () => undefined,
            lastTools: () => undefined,
            markRead: () => false,
            trackHeld: () => false,
            list: () =>
              ["mail", "calendar"].map((app) => ({
                app,
                name: "Renamed",
                url: "https://example.invalid",
                profileId: app,
                mcpUrl: "https://example.invalid/mcp",
              })),
          }),
        ),
      ),
    ),
  );
});
