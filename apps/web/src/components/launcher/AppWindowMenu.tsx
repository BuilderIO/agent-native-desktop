import { useGT } from "gt-react";
import { DownloadIcon, EllipsisIcon, MonitorIcon, SquareArrowOutUpRightIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { formatLauncherError } from "./launcherError";
import { hasT3, hasT3Shortcut, source, subscribeToT3Window } from "./sourceClient";

export function AppWindowMenu({ appId, className }: { appId: string; className?: string }) {
  const gt = useGT();
  const active = appId === "t3" && hasT3;
  const [separate, setSeparate] = useState(false);
  const [onDesktop, setOnDesktop] = useState<boolean | undefined>();
  const [open, setOpen] = useState(false);
  const [installed, setInstalled] = useState<boolean | undefined>();
  const [busy, setBusy] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the separate-window flag in step with the Electron window listener while mounted.
  useEffect(() => (active ? subscribeToT3Window(setSeparate) : undefined), [active]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- macOS can remove the bundle independently of the launcher.
  useEffect(() => {
    if (!active || !hasT3Shortcut) return;
    let current = true;
    source({ action: "standaloneStatus" }).then(
      (reply) => current && setInstalled(reply.enabled === true),
      () => current && setInstalled(undefined),
    );
    return () => {
      current = false;
    };
  }, [active]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The Desktop item lives on disk outside React and is checked only when the menu opens.
  useEffect(() => {
    if (!open || !active || !hasT3Shortcut) return;
    let current = true;
    source({ action: "desktopShortcut" }).then(
      (reply) => current && setOnDesktop(reply.enabled === true),
      () => current && setOnDesktop(false),
    );
    return () => {
      current = false;
    };
  }, [active, open]);

  if (!active || (separate && !hasT3Shortcut)) return null;

  const fail = (title: string, cause: unknown) => {
    const message = formatLauncherError(cause, "");
    toastManager.add({
      type: "error",
      title,
      // The desktop's setup hint names an internal setting, so only specific shortcut conflicts are shown.
      description: /already exists|left alone/.test(message) ? message : undefined,
    });
  };
  const label = installed ? gt("Open Mac app") : gt("Install as Mac app");
  const launch = async () => {
    setBusy(true);
    try {
      const reply = await source({ action: installed ? "standaloneOpen" : "standaloneInstall" });
      setInstalled(reply.enabled === true);
      if (!installed)
        toastManager.add({
          type: "success",
          title: gt("T3 Code (Custom) is in Applications. Sign in separately on first launch."),
        });
    } catch (cause) {
      fail(
        installed ? gt("Could not open the Mac app") : gt("Could not install the Mac app"),
        cause,
      );
      const status = await source({ action: "standaloneStatus" }).catch(() => undefined);
      if (status) setInstalled(status.enabled === true);
    }
    setBusy(false);
  };
  const toggleDesktop = async () => {
    const next = !onDesktop;
    setBusy(true);
    try {
      const reply = await source({ action: "desktopShortcut", enabled: next });
      setOnDesktop(reply.enabled === true);
    } catch (cause) {
      fail(next ? gt("Could not add to Desktop") : gt("Could not remove from Desktop"), cause);
    }
    setBusy(false);
  };

  return (
    <>
      {hasT3Shortcut && installed !== undefined && (
        <Button
          size="sm"
          variant="outline"
          aria-label={label}
          title={label}
          disabled={busy}
          onClick={() => void launch()}
        >
          {installed ? <MonitorIcon /> : <DownloadIcon />}
          <span className="hidden @xl:inline">
            {busy && !installed ? gt("Installing…") : label}
          </span>
        </Button>
      )}
      {!separate && (
        <Button
          size="sm"
          variant="ghost"
          aria-label={gt("Open in separate window")}
          title={gt("Open in separate window")}
          onClick={() =>
            void source({ action: "pop" }).catch((cause) =>
              fail(gt("Could not open a separate window"), cause),
            )
          }
        >
          <SquareArrowOutUpRightIcon />
        </Button>
      )}
      {hasT3Shortcut && (
        <Menu
          onOpenChange={(next) => {
            setOpen(next);
            if (next) setOnDesktop(undefined);
          }}
        >
          <MenuTrigger
            disabled={busy}
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                className={className}
                aria-label={gt("Window options")}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {hasT3Shortcut && (
              <MenuItem
                disabled={busy || onDesktop === undefined}
                onClick={() => void toggleDesktop()}
              >
                <MonitorIcon />
                {onDesktop ? gt("Remove from Desktop") : gt("Add to Desktop")}
              </MenuItem>
            )}
          </MenuPopup>
        </Menu>
      )}
    </>
  );
}
