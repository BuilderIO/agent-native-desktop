import type { AlwaysOnBot, EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";

import { useAlwaysOnCommands } from "../../state/alwaysOn";
import { showAlwaysOnChat } from "./showAlwaysOnChat";

/** Opens a bot's chat, starting it on the server first when it has never run. */
export function useOpenAlwaysOnBot(environmentId: EnvironmentId | null) {
  const navigate = useNavigate();
  const commands = useAlwaysOnCommands();
  return async (bot: AlwaysOnBot): Promise<void> => {
    if (environmentId === null) return;
    let threadId = bot.threadId;
    if (threadId === null) {
      const result = await commands.ensureBot({ environmentId, input: { id: bot.id } });
      if (result._tag !== "Success") return;
      threadId = result.value.bot.threadId;
    }
    if (threadId === null) return;
    await showAlwaysOnChat(navigate, environmentId, threadId);
  };
}
