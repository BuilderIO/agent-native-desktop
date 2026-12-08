import { IconPlus } from "@tabler/icons-react";
import { nextAssistantName } from "@t3tools/shared/assistantName";
import { useGT } from "gt-react";

import { useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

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

export function AssistantCreateButton({ visible }: { readonly visible: boolean }) {
  const gt = useGT();
  const createAssistant = useCreateAssistant();
  if (!visible || createAssistant === null) return null;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className="pointer-events-auto ml-1 flex size-8 items-center justify-center rounded-md text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]"
            aria-label={gt("New assistant")}
            onClick={() => void createAssistant()}
          >
            <IconPlus aria-hidden="true" className="size-4" />
          </button>
        }
      />
      <TooltipPopup side="bottom">{gt("New assistant")}</TooltipPopup>
    </Tooltip>
  );
}
