import { ShellIcon, type ShellAppEntry } from "@agent-native/shell";
import { Menu } from "@base-ui/react/menu";
import { IconAppWindow, IconTrash } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { formatLauncherError } from "../launcher/launcherError";
import { nativeProcessName } from "../launcher/nativeWindowClient";
import { hasT3Shortcut, source } from "../launcher/sourceClient";
import { toastManager } from "../ui/toast";

/** Native Mac apps and T3 already have their own Mac app; every other app gets a Dock shortcut. */
const supportsMacAppShortcut = (entry: ShellAppEntry) =>
  hasT3Shortcut && entry.appId !== "t3" && !nativeProcessName(entry.appId);

export function useMacAppMenu(entry: ShellAppEntry) {
  const gt = useGT();
  const [installed, setInstalled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  if (!supportsMacAppShortcut(entry)) return null;

  const macApp = { name: entry.displayName, url: entry.url };

  function onOpenChange(open: boolean) {
    const id = ++request.current;
    setInstalled(undefined);
    setBusy(false);
    if (!open) return;
    void source({ action: "macAppStatus", macApp })
      .then((reply) => reply.macApp)
      .catch(() => undefined)
      .then((status) => {
        if (id === request.current) setInstalled(status?.supported ? status.installed : undefined);
      });
  }

  function run() {
    if (busy || installed === undefined) return;
    const id = ++request.current;
    const install = !installed;
    setBusy(true);
    void source({
      action: install ? "macAppInstall" : "macAppRemove",
      macApp,
    })
      .then((reply) => {
        if (id === request.current) setInstalled(reply.macApp?.installed);
      })
      .catch((cause) => {
        toastManager.add({
          type: "error",
          title: install ? gt("Could not install the Mac app") : gt("Could not remove the Mac app"),
          description: formatLauncherError(cause, ""),
        });
      })
      .finally(() => {
        if (id === request.current) setBusy(false);
      });
  }

  return {
    onOpenChange,
    items: (
      <Menu.Item className="menu-item" disabled={busy || installed === undefined} onClick={run}>
        <span className="menu-item-leading">
          <ShellIcon icon={installed ? IconTrash : IconAppWindow} />
        </span>
        {installed ? gt("Remove Mac app") : gt("Install as Mac app")}
      </Menu.Item>
    ),
  };
}
