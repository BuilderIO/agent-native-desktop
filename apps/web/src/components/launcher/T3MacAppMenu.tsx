import { useGT } from "gt-react";
import { AppWindowIcon, DownloadIcon, EllipsisIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { OriginalMark, type HistorySlot } from "./historySlot";
import { AdvancedMenuItems } from "./customModAdvanced";
import { formatLauncherError } from "./launcherError";
import { hasT3Shortcut, source } from "./sourceClient";

type Action = "install" | "update" | "remove";

/**
 * T3's `...` menu after Mods: install, open, update or remove the standalone T3 (Custom)
 * Mac app, beside History. Do not fold these into the layout menu; they are not layouts.
 */
export function T3MacAppMenu({ history = null }: { readonly history?: HistorySlot | null }) {
  const gt = useGT();
  const [installed, setInstalled] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const [onDesktop, setOnDesktop] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!hasT3Shortcut && !history) return null;

  async function refresh(open: boolean) {
    if (!open) return;
    const [app, shortcut] = await Promise.all([
      source({ action: "standaloneStatus" }).catch(() => null),
      source({ action: "desktopShortcut" }).catch(() => null),
    ]);
    setInstalled(app?.enabled === true);
    setOutdated(app?.updatePending === true);
    setOnDesktop(shortcut?.enabled === true);
  }

  async function run(action: Action) {
    setBusy(true);
    try {
      if (action === "remove") await source({ action: "desktopShortcut", enabled: false });
      else await source({ action: action === "install" ? "standaloneInstall" : "standaloneOpen" });
      if (action === "install")
        toastManager.add({
          type: "success",
          title: gt("T3 (Custom) is in Applications. Sign in separately on first launch."),
        });
    } catch (cause) {
      const failures = {
        install: gt("Could not install the Mac app"),
        update: outdated ? gt("Could not update the Mac app") : gt("Could not open the Mac app"),
        remove: gt("Could not remove from Desktop"),
      };
      const message = formatLauncherError(cause, "");
      toastManager.add({
        type: "error",
        title: failures[action],
        description: message || undefined,
      });
    }
    setBusy(false);
  }

  const label = hasT3Shortcut ? gt("Mac app options") : gt("More");
  return (
    <Menu
      onOpenChange={(open) => {
        void refresh(open);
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
          {busy ? <Spinner /> : <EllipsisIcon />}
          <OriginalMark slot={history} />
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        {hasT3Shortcut && (
          <>
            {installed ? (
              // Opening syncs the installed app first, so one item covers both.
              <MenuItem onClick={() => void run("update")}>
                {outdated ? (
                  <RefreshCwIcon className="text-muted-foreground" />
                ) : (
                  <AppWindowIcon className="text-muted-foreground" />
                )}
                {outdated ? gt("Update Mac app") : gt("Open Mac app")}
              </MenuItem>
            ) : (
              <MenuItem onClick={() => void run("install")}>
                <DownloadIcon className="text-muted-foreground" />
                {gt("Install as Mac app")}
              </MenuItem>
            )}
            {onDesktop ? (
              <MenuItem onClick={() => void run("remove")}>
                <Trash2Icon className="text-muted-foreground" />
                {gt("Remove from Desktop")}
              </MenuItem>
            ) : null}
          </>
        )}
        {history && (
          <>
            {hasT3Shortcut && <MenuSeparator />}
            {history.compare}
            {history.item}
          </>
        )}
        <AdvancedMenuItems appId="t3" />
      </MenuPopup>
    </Menu>
  );
}
