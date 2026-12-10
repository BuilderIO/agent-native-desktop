import { nextAssistantName } from "@t3tools/shared/assistantName";

import { useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";

/** Creates and opens a new assistant; null until the default assistant is on. */
export function useCreateAssistant(): (() => Promise<void>) | null {
  const alwaysOn = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const openBot = useOpenAlwaysOnBot(alwaysOn.environmentId);
  const defaultBot = alwaysOn.enabled ? alwaysOn.state?.bots.find((bot) => bot.isDefault) : null;
  if (defaultBot === undefined || defaultBot === null) return null;
  return async () => {
    if (alwaysOn.environmentId === null) return;
    const result = await commands.upsertBot({
      environmentId: alwaysOn.environmentId,
      input: {
        name: nextAssistantName(alwaysOn.state?.bots ?? []),
        icon: "bot",
        instructions: "",
        proactive: false,
        wakes: [],
      },
    });
    if (result._tag === "Success") void openBot(result.value.bot);
  };
}
