import { Menu } from "@base-ui/react/menu";
import {
  LABS_WORKSPACE_ID,
  ShellIcon,
  reloadWorkspaceApp,
  toggleWorkspaceAppChat,
  type ShellAppEntry,
  type WorkspaceAppMode,
} from "@agent-native/shell";
import { IconAt, IconDots, IconLayoutSidebarLeftCollapse, IconRefresh } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";
import { usePrimarySettings } from "../../hooks/useSettings";
import { useAlwaysOn } from "../../state/alwaysOn";
import { LOCAL_AGENT_TAGS_ID } from "../onboarding/starterCatalog";
import { LocalAgentMentionDialog } from "./LocalAgentMentionDialog";

const MENTION_APPS = new Set(["mail-2", "content-2", "slack-2", "merge-2"]);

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
  const navigate = useNavigate();
  const [tagOpen, setTagOpen] = useState(false);
  const alwaysOn = useAlwaysOn();
  const enabled = usePrimarySettings((settings) =>
    settings.enabledStarterMods.includes(LOCAL_AGENT_TAGS_ID),
  );
  const assistants =
    alwaysOn.state?.bots.filter((bot) => bot.handle && (alwaysOn.enabled || !bot.isDefault)) ?? [];
  const canTag =
    enabled && entry.workspaceId === LABS_WORKSPACE_ID && MENTION_APPS.has(entry.catalogId ?? "");
  return (
    <>
      <Menu.Root>
        <Menu.Trigger aria-label={gt("More")} className={triggerClassName}>
          <ShellIcon icon={IconDots} />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner className="menu-positioner" side="bottom" align="end" sideOffset={4}>
            <Menu.Popup className="menu-popup" data-variant="soft" data-color="gray">
              {canTag ? (
                <Menu.Item
                  className="menu-item"
                  onClick={() => {
                    if (assistants.length > 0) setTagOpen(true);
                    else void navigate({ to: "/settings/assistants" });
                  }}
                >
                  <span className="menu-item-leading">
                    <ShellIcon icon={IconAt} />
                  </span>
                  {gt("Tag a local assistant")}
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
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {canTag && tagOpen && alwaysOn.environmentId !== null ? (
        <LocalAgentMentionDialog
          entry={entry}
          environmentId={alwaysOn.environmentId}
          assistants={assistants}
          onClose={() => setTagOpen(false)}
        />
      ) : null}
    </>
  );
}
