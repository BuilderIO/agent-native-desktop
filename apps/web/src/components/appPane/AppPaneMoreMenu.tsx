import { Menu } from "@base-ui/react/menu";
import {
  ShellIcon,
  reloadWorkspaceApp,
  toggleWorkspaceAppChat,
  type ShellAppEntry,
  type WorkspaceAppMode,
} from "@agent-native/shell";
import { IconDots, IconLayoutSidebarLeftCollapse, IconRefresh } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { CustomAppMenu } from "../customApps/CustomAppMenu";

/**
 * The app pane header's More menu (ENG-14731). It holds the pane actions that already existed
 * (reload, and hiding the chat beside the app) on the design system's menu part.
 */
export function AppPaneMoreMenu({
  entry,
  mode,
  triggerClassName,
}: {
  entry: ShellAppEntry;
  mode: WorkspaceAppMode;
  triggerClassName: string;
}) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  return (
    <Menu.Root>
      <Menu.Trigger aria-label={gt("More")} className={triggerClassName}>
        <ShellIcon icon={IconDots} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="menu-positioner" side="bottom" align="end" sideOffset={4}>
          <Menu.Popup className="menu-popup" data-variant="soft" data-color="gray">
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
            <CustomAppMenu environmentId={environmentId} entry={entry} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
