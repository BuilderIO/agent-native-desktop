import { EllipsisVerticalIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { OriginalMark, type HistorySlot } from "./historySlot";

export function AppOptionsMenu({
  label,
  history = null,
  busy = false,
  onOpenChange,
  children,
}: {
  label: string;
  history?: HistorySlot | null;
  busy?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Menu
      onOpenChange={(open) => {
        onOpenChange?.(open);
        if (open) history?.onOpen?.();
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              ref={history?.anchor}
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="relative"
                  aria-label={label}
                  aria-busy={busy}
                  disabled={busy}
                />
              }
            />
          }
        >
          {busy ? <Spinner /> : <EllipsisVerticalIcon />}
          <OriginalMark slot={history} />
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" surface="solid">
        {children}
      </MenuPopup>
    </Menu>
  );
}
