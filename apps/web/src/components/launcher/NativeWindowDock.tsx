import { T } from "gt-react";
import { useEffect, useState } from "react";
import { Switch } from "../ui/switch";
import { nativeWindowMode, setNativeDockHidden } from "./nativeWindowClient";

/**
 * Docked keeps the native app over the right pane; off snaps the two windows side by side.
 * The native window steps aside whenever this tab is not showing.
 */
export function NativeWindowDock({
  processName,
  visible,
}: {
  readonly processName: string;
  readonly visible: boolean;
}) {
  const [docked, setDocked] = useState(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the desktop's current window mode on mount.
  useEffect(() => {
    let live = true;
    void nativeWindowMode().then(
      (mode) => live && setDocked(mode === "docked"),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The native window belongs to this tab, so it follows the tab's visibility.
  useEffect(() => {
    void setNativeDockHidden(processName, !visible);
    return () => void setNativeDockHidden(processName, true);
  }, [processName, visible]);
  return (
    <label className="flex items-center gap-2 text-sm text-muted-foreground">
      <Switch
        size="sm"
        checked={docked}
        onCheckedChange={(next) => {
          setDocked(next);
          void nativeWindowMode(next ? "docked" : "side-by-side").catch(() => undefined);
        }}
      />
      <T>Dock in window</T>
    </label>
  );
}
