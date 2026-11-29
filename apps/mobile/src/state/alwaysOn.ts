import type { AlwaysOnBot, AlwaysOnBotId, AlwaysOnState, EnvironmentId } from "@t3tools/contracts";

import { useEnvironments } from "./environments";
import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";
import { useAtomCommand } from "./use-atom-command";

export interface AlwaysOnView {
  /** The connected machine that runs the assistant; null while none has the Labs switch on. */
  readonly environmentId: EnvironmentId | null;
  readonly appCardsEnabled: boolean;
  /** Null until the server answers: no bots is a state, not the absence of an answer. */
  readonly state: AlwaysOnState | null;
  readonly error: string | null;
  readonly refresh: () => void;
}

/** The assistant lives on the machine that stays up, so the phone follows the first one that offers it. */
export function useAlwaysOn(): AlwaysOnView {
  const { environments } = useEnvironments();
  const host =
    environments.find(
      (environment) =>
        environment.connection.phase === "connected" &&
        environment.serverConfig?.environment.capabilities.alwaysOn === true &&
        environment.serverConfig.settings.alwaysOnAgentEnabled,
    ) ?? null;
  const query = useEnvironmentQuery(
    host === null
      ? null
      : serverEnvironment.alwaysOnLive({ environmentId: host.environmentId, input: {} }),
  );
  return {
    environmentId: host?.environmentId ?? null,
    appCardsEnabled: host?.serverConfig?.settings.alwaysOnAppCardsEnabled === true,
    state: query.data,
    error: query.error,
    refresh: query.refresh,
  };
}

export function useAlwaysOnCommands() {
  return {
    ensureBot: useAtomCommand(serverEnvironment.ensureAlwaysOnBot, {
      label: "always-on ensure bot",
      reportFailure: false,
    }),
    feedAction: useAtomCommand(serverEnvironment.alwaysOnFeedAction, {
      label: "always-on feed action",
      reportFailure: true,
    }),
  };
}

export function unreadCountForBot(state: AlwaysOnState, botId: AlwaysOnBotId): number {
  return state.feed.filter((item) => item.botId === botId && item.readAt === null).length;
}

export function defaultAlwaysOnBot(state: AlwaysOnState): AlwaysOnBot | null {
  return state.bots.find((bot) => bot.isDefault) ?? state.bots[0] ?? null;
}
