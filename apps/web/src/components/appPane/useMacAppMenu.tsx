import { type ShellAppEntry, workspaceAppArtwork } from "@agent-native/shell";
import { MenuItem } from "../ui/menu";
import { LinkIcon, UnlinkIcon } from "lucide-react";
import { useGT } from "gt-react";
import { nativeLauncher } from "../launcher/nativeWindowClient";
import { useMacAppShortcut, type MacAppSpec } from "./useMacAppShortcut";

/** Native Mac apps and T3 already have their own Mac app; every other app gets a Dock shortcut. */
const supportsMacAppShortcut = (entry: ShellAppEntry) =>
  entry.appId !== "t3" && !nativeLauncher(entry.appId);

export function useMacAppMenu(entry: ShellAppEntry) {
  return useMacShortcutMenu(
    supportsMacAppShortcut(entry)
      ? {
          name: entry.displayName,
          url: entry.url,
          artwork: workspaceAppArtwork(entry.catalogId ?? entry.appId),
        }
      : null,
  );
}
export function useMacShortcutMenu(spec: MacAppSpec | null) {
  const gt = useGT();
  const shortcut = useMacAppShortcut(spec);
  if (!shortcut) return null;
  return {
    onOpenChange: shortcut.refresh,
    items: (
      <MenuItem disabled={shortcut.disabled} onClick={shortcut.toggle}>
        {shortcut.installed ? <UnlinkIcon /> : <LinkIcon />}
        {shortcut.installed === undefined
          ? gt("Checking Mac shortcut…")
          : shortcut.installed === null
            ? gt("Mac shortcut unavailable")
            : shortcut.installed
              ? gt("Remove Mac shortcut")
              : gt("Add Mac shortcut")}
      </MenuItem>
    ),
  };
}
