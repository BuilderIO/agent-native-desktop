import type { AlwaysOnBot, AlwaysOnBotId, AlwaysOnState, EnvironmentId } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { useAtomCommand } from "./use-atom-command";
import { usePrimarySettings } from "../hooks/useSettings";
import { usePrimaryEnvironment } from "./environments";
import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";

export function useAlwaysOnStateForEnvironment(environmentId: EnvironmentId | null) {
  return useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.alwaysOnLive({ environmentId, input: {} }),
    useMessages(),
  );
}

export interface AlwaysOnView {
  readonly environmentId: EnvironmentId | null;
  /** The setting for the whole assistant; everything else hides when it is off. */
  readonly enabled: boolean;
  readonly proactiveEnabled: boolean;
  readonly appCardsEnabled: boolean;
  /** Null until the server answers: no bots is a state, not the absence of an answer. */
  readonly state: AlwaysOnState | null;
  readonly error: string | null;
  readonly refresh: () => void;
}

/** The always-on assistant lives on the primary environment: the machine that stays up. */
export function useAlwaysOn(): AlwaysOnView {
  const environment = usePrimaryEnvironment();
  const enabled = usePrimarySettings((settings) => settings.alwaysOnAgentEnabled);
  const proactiveEnabled = usePrimarySettings((settings) => settings.alwaysOnProactiveEnabled);
  const appCardsEnabled = usePrimarySettings((settings) => settings.alwaysOnAppCardsEnabled);
  const connected =
    environment !== null &&
    environment.connection.phase === "connected" &&
    environment.serverConfig !== null;
  const query = useAlwaysOnStateForEnvironment(
    enabled && connected ? environment.environmentId : null,
  );
  return {
    environmentId: environment?.environmentId ?? null,
    enabled,
    proactiveEnabled,
    appCardsEnabled,
    state: query.data,
    error: query.error,
    refresh: query.refresh,
  };
}

export function useAlwaysOnCommands() {
  return {
    ensureBot: useAtomCommand(serverEnvironment.ensureAlwaysOnBot, {
      label: "always-on ensure bot",
    }),
    configureBotConnection: useAtomCommand(serverEnvironment.configureAlwaysOnBotConnection, {
      label: "always-on configure bot connection",
    }),
    upsertBot: useAtomCommand(serverEnvironment.upsertAlwaysOnBot, {
      label: "always-on save bot",
    }),
    deleteBot: useAtomCommand(serverEnvironment.deleteAlwaysOnBot, {
      label: "always-on delete bot",
    }),
    feedAction: useAtomCommand(serverEnvironment.alwaysOnFeedAction, {
      label: "always-on feed action",
    }),
    wakeNow: useAtomCommand(serverEnvironment.wakeAlwaysOnBot, {
      label: "always-on wake now",
    }),
  };
}

export function unreadCountForBot(state: AlwaysOnState, botId: AlwaysOnBotId): number {
  return state.feed.filter((item) => item.botId === botId && item.readAt === null).length;
}

export function defaultAlwaysOnBot(state: AlwaysOnState): AlwaysOnBot | null {
  return state.bots.find((bot) => bot.isDefault) ?? state.bots[0] ?? null;
}
