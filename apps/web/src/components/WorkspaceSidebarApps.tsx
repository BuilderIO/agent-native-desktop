import { useSidebarAppFilter } from "./launcher/library";
import { workspaceAppName } from "@agent-native/shell/appNames";
import { Menu } from "@base-ui/react/menu";
import {
  MenuItemText,
  SIDEBAR_SECTION_ADD_TRIGGER_CLASS,
  SidebarApps,
  ShellIcon,
  LABS_WORKSPACE_ID,
  appPinKey,
  isPreviewWorkspaceApp,
  getPinnedAppKeys,
  openWorkspaceSettings,
  subscribeWorkspacePreferences,
  togglePinnedApp,
  useWorkspaceAppGroups,
  type ShellAppEntry,
  type SidebarAppsProps,
} from "@agent-native/shell";
import { IconDeviceLaptop, IconPlus, IconSettings, IconWorld } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { useRef, useState, useSyncExternalStore, type CSSProperties } from "react";

import { hasDesktopStore } from "../lib/appLauncher";
import { useNavigateToLauncher } from "../hooks/useNavigateToLauncher";
import { useClientSettings } from "../hooks/useSettings";
import { ConnectWorkspaceDialog } from "./ConnectWorkspaceDialog";
import { Badge } from "./ui/badge";
import { toastManager } from "./ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

const renderTooltip: SidebarAppsProps["renderTooltip"] = (label, control) => (
  <Tooltip>
    <TooltipTrigger render={control} />
    <TooltipPopup side="right" role="tooltip">
      {label}
    </TooltipPopup>
  </Tooltip>
);

async function addLocalWorkspace(): Promise<"ok" | "cancelled" | "unavailable" | "failed"> {
  const addLocal = window.desktopBridge?.workspaces?.addLocal;
  if (!addLocal) return "unavailable";
  try {
    return (await addLocal()) ?? "failed";
  } catch {
    return "failed";
  }
}

function OpenStoreItem() {
  const gt = useGT();
  const home = useNavigateToLauncher();
  return (
    <Menu.Item
      className="menu-item"
      onClick={() => {
        void home("store");
      }}
    >
      <span className="menu-item-leading">
        <ShellIcon icon={IconPlus} />
      </span>
      <MenuItemText title={gt("Open App Store")} detail={gt("Browse apps or create your own")} />
    </Menu.Item>
  );
}

/** The Apps "+" menu (ENG-14728, ref/08): connect a hosted workspace, add a local one, or manage them. */
function AddAppsMenu({
  workspaceConnectionsEnabled,
  onConnect,
  onOpenDesign,
}: {
  readonly workspaceConnectionsEnabled: boolean;
  readonly onConnect: () => void;
  readonly onOpenDesign: (() => void) | undefined;
}) {
  const gt = useGT();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const label = workspaceConnectionsEnabled ? gt("Connect a workspace") : gt("Add apps");
  const addLocal = async () => {
    const result = await addLocalWorkspace();
    if (result === "unavailable")
      toastManager.add({ type: "info", title: gt("Local workspaces need the desktop app.") });
    else if (result === "failed")
      toastManager.add({ type: "error", title: gt("Could not connect the workspace.") });
  };
  const item = "menu-item";
  const desktop = hasDesktopStore();
  return (
    <Menu.Root>
      {renderTooltip(
        label,
        <Menu.Trigger
          ref={triggerRef}
          aria-label={label}
          className={SIDEBAR_SECTION_ADD_TRIGGER_CLASS}
        >
          <ShellIcon icon={IconPlus} size={14} />
        </Menu.Trigger>,
      )}
      <Menu.Portal>
        <Menu.Positioner
          className="menu-positioner"
          // The prototype hangs the menu from the section header's left edge, not from the "+".
          anchor={() => triggerRef.current?.closest('[data-slot="sidebar-section-header"]') ?? null}
          side="bottom"
          align="start"
          alignOffset={8}
          sideOffset={4}
        >
          <Menu.Popup
            className="menu-popup"
            data-variant="soft"
            data-color="gray"
            style={
              {
                "--menu-min-width": workspaceConnectionsEnabled ? "320px" : "260px",
              } as CSSProperties
            }
          >
            {desktop ? <OpenStoreItem /> : null}
            {workspaceConnectionsEnabled ? (
              <>
                <Menu.Group>
                  <Menu.GroupLabel className="menu-group-label">
                    {gt("Add apps from a workspace")}
                  </Menu.GroupLabel>
                  <Menu.Item className={item} onClick={onConnect}>
                    <span className="menu-item-leading">
                      <ShellIcon icon={IconWorld} />
                    </span>
                    <MenuItemText
                      title={gt("Connect a workspace…")}
                      detail={gt("Adds the apps from another Agent-Native workspace")}
                    />
                  </Menu.Item>
                  <Menu.Item className={item} onClick={() => void addLocal()}>
                    <span className="menu-item-leading">
                      <ShellIcon icon={IconDeviceLaptop} />
                    </span>
                    <MenuItemText
                      title={gt("Add local workspace")}
                      detail={gt("A workspace running on this Mac")}
                    />
                  </Menu.Item>
                </Menu.Group>
                <Menu.Separator className="menu-separator" />
                {!desktop ? (
                  <Menu.Item className={item} onClick={onOpenDesign} disabled={!onOpenDesign}>
                    <span className="menu-item-leading text-muted-foreground">
                      <ShellIcon icon={IconPlus} />
                    </span>
                    <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                      <span className="text-muted-foreground">
                        <MenuItemText
                          title={gt("Create new app")}
                          detail={gt("Use Design for now")}
                        />
                      </span>
                      <Badge size="sm" variant="secondary">
                        {gt("Coming soon")}
                      </Badge>
                    </span>
                  </Menu.Item>
                ) : null}
                {!desktop ? <Menu.Separator className="menu-separator" /> : null}
                <Menu.Item className={item} onClick={() => openWorkspaceSettings()}>
                  <span className="menu-item-leading">
                    <ShellIcon icon={IconSettings} />
                  </span>
                  <MenuItemText
                    title={gt("Manage workspaces")}
                    detail={gt("Settings › Connections")}
                  />
                </Menu.Item>
              </>
            ) : desktop ? null : onOpenDesign ? (
              <Menu.Group>
                <Menu.GroupLabel className="menu-group-label flex items-center justify-between gap-2">
                  <span>{gt("Adding apps")}</span>
                  <Badge size="sm" variant="secondary">
                    {gt("Coming soon")}
                  </Badge>
                </Menu.GroupLabel>
                <Menu.Item className={item} onClick={onOpenDesign}>
                  <span className="menu-item-leading text-muted-foreground">
                    <ShellIcon icon={IconPlus} />
                  </span>
                  <MenuItemText title={gt("Create new app")} detail={gt("Use Design for now")} />
                </Menu.Item>
              </Menu.Group>
            ) : (
              <Menu.Item className={item} disabled>
                <span className="menu-item-leading text-muted-foreground">
                  <ShellIcon icon={IconPlus} />
                </span>
                <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <span className="text-muted-foreground">{gt("Adding apps")}</span>
                  <Badge size="sm" variant="secondary">
                    {gt("Coming soon")}
                  </Badge>
                </span>
              </Menu.Item>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function WorkspaceSidebarApps({
  entries,
  renderAction,
  renderBadge,
  ...props
}: Omit<
  SidebarAppsProps,
  | "groups"
  | "labels"
  | "isPinned"
  | "onTogglePin"
  | "onManageWorkspace"
  | "renderTooltip"
  | "addAction"
> & {
  readonly entries: readonly ShellAppEntry[];
}) {
  const gt = useGT();
  const workspaceConnectionsEnabled = useClientSettings(
    (settings) => settings.workspaceConnectionsEnabled,
  );
  const appsLabel = gt("Apps");
  const includeApp = useSidebarAppFilter();
  const groups = useWorkspaceAppGroups(appsLabel, includeApp);
  const pins = useSyncExternalStore(
    subscribeWorkspacePreferences,
    getPinnedAppKeys,
    getPinnedAppKeys,
  );
  const installedEntries = entries.filter(includeApp);
  const [connectOpen, setConnectOpen] = useState(false);
  const design = installedEntries.find(
    (entry) => entry.workspaceId === LABS_WORKSPACE_ID && entry.catalogId === "design",
  );
  if (entries.length === 0) return null;
  return (
    <>
      <SidebarApps
        {...props}
        // Custom app menus exist for Labs apps only, as in the catalogue this replaced.
        renderAction={(entry) =>
          entry.workspaceId === LABS_WORKSPACE_ID ? renderAction?.(entry) : null
        }
        groups={groups}
        isPinned={(entry) => pins.includes(appPinKey(entry))}
        onTogglePin={togglePinnedApp}
        onManageWorkspace={workspaceConnectionsEnabled ? openWorkspaceSettings : undefined}
        renderTooltip={renderTooltip}
        renderBadge={(entry) => (
          <>
            {renderBadge?.(entry)}
            {isPreviewWorkspaceApp(entry) ? (
              <Badge size="sm" variant="secondary">
                {gt("Preview")}
              </Badge>
            ) : null}
          </>
        )}
        addAction={
          <AddAppsMenu
            workspaceConnectionsEnabled={workspaceConnectionsEnabled}
            onConnect={() => setConnectOpen(true)}
            onOpenDesign={design ? () => props.onOpen(design) : undefined}
          />
        }
        labels={{
          apps: appsLabel,
          pinned: gt("Pinned"),
          pinnedHint: gt("Apps you pinned, from any workspace"),
          pin: (entry) => gt("Pin {app}", { app: workspaceAppName(entry) }),
          unpin: (entry) => gt("Unpin {app}", { app: workspaceAppName(entry) }),
          pinTooltip: gt("Pin", { $context: "verb, pins an app" }),
          unpinTooltip: gt("Unpin", { $context: "verb, unpins an app" }),
          manage: (workspace) => gt("Manage {workspace}", { workspace }),
          manageTooltip: gt("Manage workspace"),
          noApps: gt("No apps in this workspace yet"),
        }}
      />
      {workspaceConnectionsEnabled ? (
        <ConnectWorkspaceDialog open={connectOpen} onOpenChange={setConnectOpen} />
      ) : null}
    </>
  );
}
