import { Menu } from "@base-ui/react/menu";
import {
  ShellIcon,
  openWorkspaceAppSettings,
  reloadWorkspaceApp,
  toggleWorkspaceAppChat,
  type ShellAppEntry,
  type WorkspaceAppMode,
} from "@agent-native/shell";
import {
  IconBrush,
  IconDots,
  IconLayoutSidebarLeftCollapse,
  IconRefresh,
} from "@tabler/icons-react";
import { useGT } from "gt-react";
import { useState } from "react";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { CustomAppMenu } from "../customApps/CustomAppMenu";
import { AppStyleDialog } from "./AppStyleDialog";
import { useMacAppMenu } from "./useMacAppMenu";
import { useMailShortcutMenu } from "./useMailShortcutMenu";

/**
 * The app pane header's More menu (ENG-14731). It holds the pane actions that already existed
 * (reload, and hiding the chat beside the app) on the design system's menu part.
 */
export function AppPaneMoreMenu({
  entry,
  mode,
  triggerClassName,
  tab,
}: {
  entry: ShellAppEntry;
  mode: WorkspaceAppMode;
  triggerClassName?: string;
  tab?: React.ReactElement;
}) {
  const gt = useGT();
  const mailShortcut = useMailShortcutMenu(entry);
  const macApp = useMacAppMenu(entry);
  const environmentId = usePrimaryEnvironmentId();
  const [styling, setStyling] = useState(false);
  return (
    <>
      <Menu.Root
        onOpenChange={(open) => {
          mailShortcut?.onOpenChange(open);
          macApp?.onOpenChange(open);
        }}
      >
        {tab ? (
          <Menu.Trigger render={tab} />
        ) : (
          <Menu.Trigger aria-label={gt("More")} className={triggerClassName}>
            <ShellIcon icon={IconDots} />
          </Menu.Trigger>
        )}
        <Menu.Portal>
          <Menu.Positioner className="menu-positioner" side="bottom" align="end" sideOffset={4}>
            <Menu.Popup className="menu-popup" data-variant="soft" data-color="gray">
              {tab && ["voice", "clips", "meeting-notes", "calendar"].includes(entry.appId) ? (
                <Menu.Item
                  className="menu-item"
                  onClick={() => void openWorkspaceAppSettings(entry, mode)}
                >
                  {gt("App settings")}
                </Menu.Item>
              ) : null}
              <Menu.Item className="menu-item" onClick={() => reloadWorkspaceApp()}>
                <span className="menu-item-leading">
                  <ShellIcon icon={IconRefresh} />
                </span>
                {gt("Reload {appName}", { appName: entry.displayName })}
              </Menu.Item>
              {mode === "panel" ? (
                <Menu.Item className="menu-item" onClick={() => toggleWorkspaceAppChat()}>
                  <span className="menu-item-leading">
                    <ShellIcon icon={IconLayoutSidebarLeftCollapse} />
                  </span>
                  {gt("Hide chat")}
                </Menu.Item>
              ) : null}
              <Menu.Item className="menu-item" onClick={() => setStyling(true)}>
                <span className="menu-item-leading">
                  <ShellIcon icon={IconBrush} />
                </span>
                {gt("Customize appearance")}
              </Menu.Item>
              {mailShortcut?.items}
              {macApp?.items}
              <CustomAppMenu environmentId={environmentId} entry={entry} />
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <AppStyleDialog entry={entry} open={styling} onOpenChange={setStyling} />
    </>
  );
}
