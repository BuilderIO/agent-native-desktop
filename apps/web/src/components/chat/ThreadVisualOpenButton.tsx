import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { PanelRightIcon } from "lucide-react";
import { flushSync } from "react-dom";

import { type ThreadVisualTarget, useRightPanelStore } from "../../rightPanelStore";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function ThreadVisualOpenButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly target: ThreadVisualTarget;
  readonly size: "icon-xs" | "icon-sm";
  readonly variant: "ghost" | "glass";
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const open = () => useRightPanelStore.getState().openThreadVisual(props.threadRef, props.target);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={gt`Open in right panel`}
            size={props.size}
            variant={props.variant}
            disabled={props.disabled}
            onClick={() => {
              if (
                !document.startViewTransition ||
                matchMedia("(prefers-reduced-motion: reduce)").matches
              ) {
                open();
                return;
              }
              const transition = document.startViewTransition(() => flushSync(open));
              void transition.ready.catch(() => undefined);
            }}
          />
        }
      >
        <PanelRightIcon />
      </TooltipTrigger>
      <TooltipPopup side="left">
        <T>Open in right panel</T>
      </TooltipPopup>
    </Tooltip>
  );
}
