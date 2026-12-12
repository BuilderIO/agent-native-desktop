import {
  AppsLauncher,
  getConnectedWorkspaces,
  getPinnedAppKeys,
  isPreviewWorkspaceApp,
  openWorkspaceSettings,
  subscribeWorkspacePreferences,
  togglePinnedApp,
  type AppsLauncherProps,
} from "@agent-native/shell";
import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { Badge } from "./ui/badge";
import { Input } from "./ui/input";

export function WorkspaceAppsLauncher(
  props: Omit<
    AppsLauncherProps,
    | "pins"
    | "connected"
    | "onTogglePin"
    | "onManageWorkspace"
    | "labels"
    | "renderBadge"
    | "renderSearchInput"
  >,
) {
  const gt = useGT();
  const appsLabel = gt("Apps");
  const workspaceConnectionsEnabled = useClientSettings(
    (settings) => settings.workspaceConnectionsEnabled,
  );
  const pins = useSyncExternalStore(
    subscribeWorkspacePreferences,
    getPinnedAppKeys,
    getPinnedAppKeys,
  );
  const connected = useSyncExternalStore(
    subscribeWorkspacePreferences,
    getConnectedWorkspaces,
    getConnectedWorkspaces,
  );
  return (
    <AppsLauncher
      {...props}
      entries={props.entries.filter((entry) => entry.appId !== "browser")}
      pins={pins}
      connected={connected}
      onTogglePin={togglePinnedApp}
      onManageWorkspace={workspaceConnectionsEnabled ? openWorkspaceSettings : undefined}
      renderSearchInput={({ label, value, onValueChange }) => (
        <Input
          type="search"
          size="sm"
          aria-label={label}
          placeholder={label}
          autoComplete="off"
          value={value}
          onChange={(event) => onValueChange(event.currentTarget.value)}
        />
      )}
      renderBadge={(entry) =>
        isPreviewWorkspaceApp(entry) ? (
          <Badge size="sm" variant="secondary">
            {gt("Preview")}
          </Badge>
        ) : null
      }
      labels={{
        heading: appsLabel,
        builtInApps: appsLabel,
        pinned: gt("Pinned"),
        allPinned: gt("Every app here is pinned"),
        noApps: gt("No apps in this workspace yet"),
        pin: (entry) => gt("Pin {app}", { app: entry.displayName }),
        unpin: (entry) => gt("Unpin {app}", { app: entry.displayName }),
        pinTooltip: gt("Pin", { $context: "verb, pins an app" }),
        unpinTooltip: gt("Unpin", { $context: "verb, unpins an app" }),
        manage: (workspace) => gt("Manage {workspace}", { workspace }),
        manageTooltip: gt("Manage workspace"),
        searchPlaceholder: gt("Search apps"),
        showAll: (count) => gt("Show all ({count})", { count }),
        showLess: gt("Show less"),
      }}
    />
  );
}
