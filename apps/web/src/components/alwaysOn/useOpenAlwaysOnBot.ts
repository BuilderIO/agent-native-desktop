import type { AlwaysOnBot } from "@t3tools/contracts/alwaysOn";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";

import { useAlwaysOnCommands } from "../../state/alwaysOn";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { showAlwaysOnChat } from "./showAlwaysOnChat";

/** Opens a bot's chat, starting it on the server first when it has never run. */
export function useOpenAlwaysOnBot(environmentId: EnvironmentId | null) {
  const navigate = useNavigate();
  const commands = useAlwaysOnCommands();
  const setMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode);
  return async (bot: AlwaysOnBot): Promise<void> => {
    if (environmentId === null) return;
    let threadId = bot.threadId;
    if (threadId === null) {
      const result = await commands.ensureBot({ environmentId, input: { id: bot.id } });
      if (result._tag !== "Success") return;
      threadId = result.value.bot.threadId;
      // The server creates chats with Full Access. Only change a new local assistant's first chat.
      if (threadId !== null && !bot.isDefault && !bot.externalProvider) {
        const mode = await setMode({
          environmentId,
          input: {
            threadId,
            runtimeMode: "approval-required",
            createdAt: new Date().toISOString(),
          },
        });
        if (mode._tag !== "Success") return;
      }
    }
    if (threadId === null) return;
    await showAlwaysOnChat(navigate, environmentId, threadId);
  };
}
