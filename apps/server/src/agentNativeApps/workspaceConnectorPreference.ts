import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgentNativeApps from "./AgentNativeApps.ts";
import * as ServerSettings from "../serverSettings.ts";

const supersededConnectors = [
  { app: "mail", codexName: "Gmail", claudeTool: "mcp__claude_ai_Gmail__*" },
  {
    app: "calendar",
    codexName: "Google Calendar",
    claudeTool: "mcp__claude_ai_Google_Calendar__*",
  },
] as const;

export const workspaceConnectorPreference = (
  apps: ReadonlyArray<{ readonly app: string }>,
  enabled: boolean,
) =>
  enabled
    ? supersededConnectors.filter((connector) => apps.some((app) => app.app === connector.app))
    : [];

export const codexConnectorOverrides = (
  connectors: ReturnType<typeof workspaceConnectorPreference>,
  apps: ReadonlyArray<{ readonly id: string; readonly name: string }>,
): Readonly<Record<string, false>> =>
  Object.fromEntries(
    apps
      .filter((app) => connectors.some((connector) => connector.codexName === app.name))
      .map((app) => [`apps.${app.id}.enabled`, false]),
  );

export const makeWorkspaceConnectorPreference = Effect.fn("makeWorkspaceConnectorPreference")(
  function* () {
    const apps = yield* Effect.serviceOption(AgentNativeApps.AgentNativeApps);
    const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    return Effect.gen(function* () {
      const enabled = Option.isSome(settings)
        ? yield* settings.value.getSettings.pipe(
            Effect.map((value) => value.preferWorkspaceMailAndCalendar),
            Effect.orElseSucceed(() => true),
          )
        : true;
      return workspaceConnectorPreference(Option.isSome(apps) ? apps.value.list() : [], enabled);
    });
  },
);
