import { useWorkspaceAppHistory, navigateWorkspaceAppHistory } from "@agent-native/shell";
import type { ShellAppEntry } from "@agent-native/shell";
import { useGT } from "gt-react";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Back and Forward for an app that runs in a webview, leading the pane header's right side. */
export function WorkspaceAppNavButtons({ app }: { readonly app: ShellAppEntry }) {
  const gt = useGT();
  const { canGoBack, canGoForward } = useWorkspaceAppHistory(app);
  const items = [
    { direction: "back", label: gt("Back"), enabled: canGoBack, Icon: ArrowLeftIcon },
    { direction: "forward", label: gt("Forward"), enabled: canGoForward, Icon: ArrowRightIcon },
  ] as const;
  return (
    <>
      {items.map(({ direction, label, enabled, Icon }) => (
        <Tooltip key={direction}>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={label}
                disabled={!enabled}
                onClick={() => navigateWorkspaceAppHistory(direction)}
              />
            }
          >
            <Icon className="size-4" />
          </TooltipTrigger>
          <TooltipPopup>{label}</TooltipPopup>
        </Tooltip>
      ))}
    </>
  );
}
