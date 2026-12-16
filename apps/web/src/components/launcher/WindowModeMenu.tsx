import { useGT } from "gt-react";
import {
  AppWindowIcon,
  Columns2Icon,
  ExternalLinkIcon,
  PictureInPicture2Icon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  nativeProcessName,
  setNativeDockHidden,
  useNativeWindowMode,
  type NativeWindowMode,
} from "./nativeWindowClient";
import { formatLauncherError } from "./launcherError";
import { hasT3, source, subscribeToT3Window } from "./sourceClient";

type Choice = "docked" | "side-by-side" | "off" | "embedded" | "separate";

/**
 * The one control for how an app is shown: native Mac apps dock, tile or float; embeddable apps
 * stay in the pane or pop out. Sits beside Mods in the pane header.
 */
export function WindowModeMenu({ appId }: { readonly appId: string }) {
  const processName = nativeProcessName(appId);
  if (processName) return <NativeModeMenu processName={processName} />;
  if (appId === "t3" && hasT3) return <EmbeddedModeMenu />;
  return null;
}

function NativeModeMenu({ processName }: { readonly processName: string }) {
  const gt = useGT();
  const [mode, setMode] = useNativeWindowMode();
  const [open, setOpen] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A docked native window paints over DOM menus, so it steps aside while the menu is open.
  useEffect(() => {
    if (!open) return;
    void setNativeDockHidden(processName, true);
    return () => void setNativeDockHidden(processName, false);
  }, [open, processName]);
  const modes: readonly (readonly [NativeWindowMode, string, LucideIcon])[] = [
    ["docked", gt("Dock in window"), PictureInPicture2Icon],
    ["side-by-side", gt("Side by side"), Columns2Icon],
    ["off", gt("Separate window"), ExternalLinkIcon],
  ];
  return (
    <ModeMenu
      label={gt("Window layout")}
      value={mode}
      open={open}
      onOpenChange={setOpen}
      onChange={(next) => setMode(next as NativeWindowMode)}
      options={modes.map(([id, label, icon]) => ({ id, label, icon }))}
    />
  );
}

function EmbeddedModeMenu() {
  const gt = useGT();
  const [separate, setSeparate] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the separate-window flag in step with the Electron window listener while mounted.
  useEffect(() => subscribeToT3Window(setSeparate), []);
  return (
    <ModeMenu
      label={gt("Window layout")}
      value={separate ? "separate" : "embedded"}
      onChange={(next) => {
        if (next !== "separate" || separate) return;
        void Promise.resolve()
          .then(() => source({ action: "pop" }))
          .catch((cause) =>
            toastManager.add({
              type: "error",
              title: gt("Could not open a separate window"),
              description: formatLauncherError(cause, ""),
            }),
          );
      }}
      options={[
        { id: "embedded", label: gt("Embedded"), icon: AppWindowIcon },
        { id: "separate", label: gt("Separate window"), icon: ExternalLinkIcon },
      ]}
    />
  );
}

function ModeMenu({
  label,
  value,
  options,
  onChange,
  open,
  onOpenChange,
}: {
  readonly label: string;
  readonly value: Choice;
  readonly options: readonly { id: Choice; label: string; icon: LucideIcon }[];
  readonly onChange: (next: Choice) => void;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const Current = options.find((option) => option.id === value)?.icon ?? AppWindowIcon;
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={label} />} />
          }
        >
          <Current />
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        <MenuRadioGroup value={value} onValueChange={(next) => onChange(next as Choice)}>
          {options.map(({ id, label: text, icon: Icon }) => (
            <MenuRadioItem key={id} value={id} closeOnClick>
              <span className="flex items-center gap-2">
                <Icon className="text-muted-foreground" />
                <span className="flex-1">{text}</span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
