import { useGT } from "gt-react";
import { AppWindowIcon, Columns2Icon, ExternalLinkIcon, type LucideIcon } from "lucide-react";
import { useLayoutEffect, useState } from "react";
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
import { nativeLauncher, useNativeWindowMode, type NativeWindowMode } from "./nativeWindowClient";
import { formatLauncherError } from "./launcherError";
import { changeGuestWindow } from "./guestWindow";
import { hasMacTools } from "./library";
import { hasT3, subscribeToT3Window } from "./sourceClient";

type Choice = "side-by-side" | "off" | "embedded" | "separate";

/**
 * The one control for how an app is shown: native Mac apps sit beside the chat or open
 * separately; embeddable apps stay in the pane or pop out. Sits beside Mods in the pane header.
 */
export function WindowModeMenu({ appId }: { readonly appId: string }) {
  if (nativeLauncher(appId)) return <NativeModeMenu />;
  if ((appId === "t3" && hasT3) || (appId === "code-server" && hasMacTools))
    return <EmbeddedModeMenu key={appId} appId={appId} />;
  return null;
}

function NativeModeMenu() {
  const gt = useGT();
  const [mode, setMode] = useNativeWindowMode();
  const modes: readonly (readonly [NativeWindowMode, string, LucideIcon])[] = [
    ["side-by-side", gt`Side by side`, Columns2Icon],
    ["off", gt`Open separately`, ExternalLinkIcon],
  ];
  return (
    <ModeMenu
      label={gt`Window layout`}
      value={mode}
      onChange={(next) => setMode(next as NativeWindowMode)}
      options={modes.map(([id, label, icon]) => ({ id, label, icon }))}
    />
  );
}

function EmbeddedModeMenu({ appId }: { readonly appId: "t3" | "code-server" }) {
  const gt = useGT();
  const [separate, setSeparate] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the separate-window flag in step with the Electron window listener while mounted.
  useLayoutEffect(() => subscribeToT3Window(setSeparate, appId), [appId]);
  const mode = separate ? "separate" : "embedded";
  return (
    <ModeMenu
      label={gt`Window layout`}
      value={mode}
      onChange={(next) => {
        if (next === mode) return;
        const action = next === "separate" ? "pop" : "dock";
        void changeGuestWindow(appId, action).catch((cause) =>
          toastManager.add({
            type: "error",
            title:
              action === "pop"
                ? gt`Could not open a separate window`
                : gt`Could not change the window.`,
            description: formatLauncherError(cause, ""),
          }),
        );
      }}
      options={[
        { id: "embedded", label: gt`Embedded`, icon: AppWindowIcon },
        { id: "separate", label: gt`Separate window`, icon: ExternalLinkIcon },
      ]}
    />
  );
}

function ModeMenu({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: Choice;
  readonly options: readonly { id: Choice; label: string; icon: LucideIcon }[];
  readonly onChange: (next: Choice) => void;
}) {
  const Current = options.find((option) => option.id === value)?.icon ?? AppWindowIcon;
  return (
    <Menu>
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
