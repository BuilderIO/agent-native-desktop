import { nextAssistantName } from "@t3tools/shared/assistantName";

import { useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";

/** Creates a named assistant without scheduling background work. */
export function useCreateAssistant(): (() => Promise<void>) | null {
  const alwaysOn = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const openBot = useOpenAlwaysOnBot(alwaysOn.environmentId);
  const { environmentId, state } = alwaysOn;
  if (environmentId === null || state === null) return null;
  return async () => {
    const result = await commands.upsertBot({
      environmentId,
      input: {
        name: nextAssistantName(state.bots),
        icon: "bot",
        instructions: "",
        proactive: false,
        wakes: [],
      },
    });
    if (result._tag === "Success") void openBot(result.value.bot);
  };
}
