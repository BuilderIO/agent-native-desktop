import { Menu } from "@base-ui/react/menu";
import {
  ShellIcon,
  openWorkspaceAppSettings,
  reloadWorkspaceApp,
  toggleWorkspaceAppChat,
  type ShellAppEntry,
  type WorkspaceAppMode,
} from "@agent-native/shell";
import { IconDots, IconLayoutSidebarLeftCollapse, IconRefresh } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useMailShortcutMenu } from "./useMailShortcutMenu";
import { CustomAppMenu } from "../customApps/CustomAppMenu";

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
  const environmentId = usePrimaryEnvironmentId();
  return (
    <Menu.Root onOpenChange={mailShortcut?.onOpenChange}>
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
            {mailShortcut?.items}
            <CustomAppMenu environmentId={environmentId} entry={entry} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
