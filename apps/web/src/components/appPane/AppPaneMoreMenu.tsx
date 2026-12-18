import { AppOptionsMenu } from "../launcher/AppOptionsMenu";
import type { HistorySlot } from "../launcher/historySlot";
import { MenuItem, MenuSeparator } from "../ui/menu";
import {
  openWorkspaceAppSettings,
  reloadWorkspaceApp,
  toggleWorkspaceAppChat,
  type ShellAppEntry,
  type WorkspaceAppMode,
} from "@agent-native/shell";
import { PaintbrushIcon, PanelLeftCloseIcon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { CustomAppMenu } from "../customApps/CustomAppMenu";
import { AppStyleDialog } from "./AppStyleDialog";
import { useMacAppMenu } from "./useMacAppMenu";
import { useMailShortcutMenu } from "./useMailShortcutMenu";

export function AppPaneMoreMenu({
  entry,
  mode,
  history = null,
  storeActions,
  showAppSettings = false,
}: {
  entry: ShellAppEntry;
  mode: WorkspaceAppMode;
  history?: HistorySlot | null;
  storeActions?: ReactNode;
  showAppSettings?: boolean;
}) {
  const gt = useGT();
  const mailShortcut = useMailShortcutMenu(entry);
  const macApp = useMacAppMenu(entry);
  const environmentId = usePrimaryEnvironmentId();
  const [styling, setStyling] = useState(false);
  return (
    <>
      <AppOptionsMenu
        label={gt("More")}
        history={history}
        onOpenChange={(open) => {
          mailShortcut?.onOpenChange(open);
          macApp?.onOpenChange(open);
        }}
      >
        {showAppSettings &&
          ["voice", "clips", "meeting-notes", "calendar"].includes(entry.appId) && (
            <MenuItem onClick={() => void openWorkspaceAppSettings(entry, mode)}>
              <SettingsIcon />
              {gt("App settings")}
            </MenuItem>
          )}
        <MenuItem onClick={() => reloadWorkspaceApp()}>
          <RefreshCwIcon />
          {gt("Reload {appName}", { appName: entry.displayName })}
        </MenuItem>
        {mode === "panel" && (
          <MenuItem onClick={() => toggleWorkspaceAppChat()}>
            <PanelLeftCloseIcon />
            {gt("Hide chat")}
          </MenuItem>
        )}
        <MenuItem onClick={() => setStyling(true)}>
          <PaintbrushIcon />
          {gt("Customize appearance")}
        </MenuItem>
        {mailShortcut?.items}
        {macApp?.items}
        {history && (
          <>
            <MenuSeparator />
            {history.compare}
            {history.item}
          </>
        )}
        <CustomAppMenu environmentId={environmentId} entry={entry} />
        {storeActions && (
          <>
            <MenuSeparator />
            {storeActions}
          </>
        )}
      </AppOptionsMenu>
      <AppStyleDialog entry={entry} open={styling} onOpenChange={setStyling} />
    </>
  );
}
