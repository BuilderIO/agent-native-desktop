import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type AlwaysOnBot } from "@t3tools/contracts/alwaysOn";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react-native";
import { Alert } from "react-native";

import { useAlwaysOnCommands } from "../../state/alwaysOn";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

/** Opens a bot's long-running chat, starting it first when nothing has opened it yet. */
export function useOpenAlwaysOnChat(
  environmentId: EnvironmentId | null,
  onOpenThread?: (threadRef: ScopedThreadRef) => void,
) {
  const gt = useGT();
  const commands = useAlwaysOnCommands();
  const selectDetail = useSelectWorkspaceDetail();
  const openThread = (threadId: ThreadId) => {
    if (environmentId === null) return;
    if (onOpenThread !== undefined) {
      onOpenThread(scopeThreadRef(environmentId, threadId));
      return;
    }
    selectDetail({
      name: "Thread",
      params: { environmentId: String(environmentId), threadId: String(threadId) },
    });
  };
  const openBot = async (bot: AlwaysOnBot) => {
    if (environmentId === null) return;
    void commands.feedAction({ environmentId, input: { botId: bot.id, action: "read" } });
    if (bot.threadId !== null) {
      openThread(bot.threadId);
      return;
    }
    const result = await commands.ensureBot({ environmentId, input: { id: bot.id } });
    if (result._tag !== "Success" || result.value.bot.threadId === null) {
      Alert.alert(gt`Could not start the chat`, gt`Check that the assistant is running.`);
      return;
    }
    openThread(result.value.bot.threadId);
  };
  return { openBot, openThread };
}
