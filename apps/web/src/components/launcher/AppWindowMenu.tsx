import type { ContextMenuItem } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { ensureLocalApi } from "~/localApi";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { formatLauncherError } from "./launcherError";
import { hasT3, hasT3Shortcut, source, subscribeToT3Window } from "./sourceClient";

type Action = "standaloneOpen" | "standaloneInstall" | "pop" | "remove";

export function AppWindowMenu({ appId, className }: { appId: string; className?: string }) {
  const gt = useGT();
  const active = appId === "t3" && hasT3;
  const [separate, setSeparate] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the separate-window flag in step with the Electron window listener while mounted.
  useEffect(() => (active ? subscribeToT3Window(setSeparate) : undefined), [active]);

  if (!active || (separate && !hasT3Shortcut)) return null;

  async function show(event: React.MouseEvent<HTMLButtonElement>) {
    if (open || busy) return;
    const trigger = event.currentTarget;
    const input = contextMenuSourceOf(event);
    const items: ContextMenuItem<Action>[] = [];
    setOpen(true);
    let action: Action | null = null;
    try {
      if (hasT3Shortcut) {
        const [app, shortcut] = await Promise.all([
          source({ action: "standaloneStatus" }).catch(() => null),
          source({ action: "desktopShortcut" }).catch(() => null),
        ]);
        if (app)
          items.push(
            app.enabled
              ? { id: "standaloneOpen", label: gt("Open Mac app") }
              : { id: "standaloneInstall", label: gt("Install as Mac app") },
          );
        if (shortcut?.enabled) items.push({ id: "remove", label: gt("Remove from Desktop") });
      }
      if (!separate) items.push({ id: "pop", label: gt("Open in new window") });
      if (!trigger.isConnected || document.activeElement !== trigger) {
        setOpen(false);
        return;
      }
      if (!items.length) {
        setOpen(false);
        toastManager.add({ type: "error", title: gt("Could not open window options") });
        return;
      }
      const rect = trigger.getBoundingClientRect();
      // A DOM menu makes useLocalTab detach the native guest. Electron menus paint above it.
      action = await ensureLocalApi().contextMenu.show(
        items,
        { x: rect.left, y: rect.bottom + 4 },
        input,
      );
      setOpen(false);
      if (!action || !trigger.isConnected) return;
      setBusy(true);
      if (action === "remove") await source({ action: "desktopShortcut", enabled: false });
      else await source({ action });
      if (action === "standaloneInstall")
        toastManager.add({
          type: "success",
          title: gt("T3 (Custom) is in Applications. Sign in separately on first launch."),
        });
    } catch (cause) {
      setOpen(false);
      const message = formatLauncherError(cause, "");
      const failures = {
        standaloneOpen: gt("Could not open the Mac app"),
        standaloneInstall: gt("Could not install the Mac app"),
        remove: gt("Could not remove from Desktop"),
        pop: gt("Could not open a separate window"),
      };
      toastManager.add({
        type: "error",
        title: action ? failures[action] : gt("Could not open window options"),
        description: /already exists|left alone/.test(message) ? message : undefined,
      });
    }
    setBusy(false);
  }
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      className={className}
      aria-label={gt("Window options")}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-busy={busy}
      aria-disabled={busy}
      onClick={(event) => void show(event)}
    >
      {busy ? <Spinner /> : <EllipsisIcon />}
    </Button>
  );
}
