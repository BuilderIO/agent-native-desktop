import { useGT } from "gt-react";
import { AdvancedMenuItems } from "./customModAdvanced";
import { CopyIcon, EllipsisIcon, GlobeIcon, HardDriveIcon } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { OriginalMark, type HistorySlot } from "./historySlot";

export interface ExcalidrawEditionControls {
  readonly onWebsite: boolean;
  readonly canCopy: boolean;
  readonly copying: boolean;
  readonly showWebsite: () => void;
  readonly showLocal: () => void;
  readonly copy: () => void;
}

let controls: ExcalidrawEditionControls | null = null;
const listeners = new Set<() => void>();

/** The mounted Excalidraw editions publish their switch here so the pane header can host it. */
export function publishExcalidrawEditionControls(next: ExcalidrawEditionControls | null) {
  controls = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function ExcalidrawEditionMenu({
  history = null,
  children,
  onOpen,
}: {
  readonly children?: ReactNode;
  readonly history?: HistorySlot | null;
  readonly onOpen?: () => void;
}) {
  const gt = useGT();
  const current = useSyncExternalStore(
    subscribe,
    () => controls,
    () => null,
  );
  if (!current && !history && !children) return null;
  const label = gt("Drawing options");
  return (
    <Menu
      onOpenChange={(open) => {
        if (!open) return;
        onOpen?.();
        history?.onOpen?.();
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              ref={history?.anchor}
              render={
                <Button size="icon-sm" variant="ghost" className="relative" aria-label={label} />
              }
            />
          }
        >
          <EllipsisIcon />
          <OriginalMark slot={history} />
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        {current && (
          <>
            <MenuRadioGroup
              value={current.onWebsite ? "website" : "local"}
              onValueChange={(next) =>
                next === "website" ? current.showWebsite() : current.showLocal()
              }
            >
              <MenuRadioItem value="website" closeOnClick>
                <span className="flex items-center gap-2">
                  <GlobeIcon className="text-muted-foreground" />
                  <span className="flex-1">{gt("Website drawing")}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
              <MenuRadioItem value="local" closeOnClick>
                <span className="flex items-center gap-2">
                  <HardDriveIcon className="text-muted-foreground" />
                  <span className="flex-1">{gt("Local edition")}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            </MenuRadioGroup>
            {current.canCopy && (
              <>
                <MenuSeparator />
                <MenuItem disabled={current.copying} onClick={current.copy}>
                  <CopyIcon />
                  {gt("Copy website drawing")}
                </MenuItem>
              </>
            )}
          </>
        )}
        {children && (
          <>
            {current && <MenuSeparator />}
            {children}
          </>
        )}
        {history && (
          <>
            {(current || children) && <MenuSeparator />}
            {/* The website is not an edition, so there is no original to compare with there. */}
            {!current?.onWebsite && history.compare}
            {history.item}
          </>
        )}
        <AdvancedMenuItems appId="excalidraw" />
      </MenuPopup>
    </Menu>
  );
}
