import { ShellIcon, type ShellAppEntry, workspaceAppArtwork } from "@agent-native/shell";
import { Menu } from "@base-ui/react/menu";
import { IconAppWindow, IconTrash } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { nativeLauncher } from "../launcher/nativeWindowClient";
import { useMacAppShortcut } from "./useMacAppShortcut";

/** Native Mac apps and T3 already have their own Mac app; every other app gets a Dock shortcut. */
const supportsMacAppShortcut = (entry: ShellAppEntry) =>
  entry.appId !== "t3" && !nativeLauncher(entry.appId);

export function useMacAppMenu(entry: ShellAppEntry) {
  const gt = useGT();
  const shortcut = useMacAppShortcut(
    supportsMacAppShortcut(entry)
      ? {
          name: entry.displayName,
          url: entry.url,
          artwork: workspaceAppArtwork(entry.catalogId ?? entry.appId),
        }
      : null,
  );
  if (!shortcut) return null;
  return {
    onOpenChange: shortcut.refresh,
    items: (
      <Menu.Item className="menu-item" disabled={shortcut.disabled} onClick={shortcut.toggle}>
        <span className="menu-item-leading">
          <ShellIcon icon={shortcut.installed ? IconTrash : IconAppWindow} />
        </span>
        {shortcut.installed ? gt("Remove Mac app") : gt("Install as Mac app")}
      </Menu.Item>
    ),
  };
}
