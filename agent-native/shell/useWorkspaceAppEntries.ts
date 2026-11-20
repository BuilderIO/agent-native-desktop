import { useSyncExternalStore } from "react";
import { observeCatalog, type WorkspaceBridge } from "./workspaceCatalog";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  desktopWorkspaces,
  parseDispatchCatalog,
  resolveWorkspaceApps,
  setDesktopCatalog,
  setDesktopLabsAppsEnabled,
  type WorkspaceDescriptor,
  type ShellAppEntry,
} from "./appProfile";

const CATALOG_CACHE_KEY = "agent-native:dispatch-catalog:v1";

/** Dispatch's rows reduced to what `parseDispatchCatalog` reads, so the cache goes through the same checks. */
const cacheRows = (workspace: WorkspaceDescriptor) =>
  workspace.apps
    .filter((app) => app.catalogId !== "dispatch")
    .map((app) => ({
      path: app.startPath,
      name: app.displayName,
      ...(app.icon ? { icon: app.icon } : {}),
    }));

function readCachedCatalog(): WorkspaceDescriptor | null {
  try {
    const raw = globalThis.localStorage?.getItem(CATALOG_CACHE_KEY);
    return raw ? parseDispatchCatalog(JSON.parse(raw), true) : null;
  } catch {
    return null;
  }
}

setDesktopCatalog(readCachedCatalog());
const labsEntries = () =>
  resolveWorkspaceApps(desktopWorkspaces(), DESKTOP_ORIGIN_ALLOWLIST).entries;
let defaults = labsEntries();
let localEntries: readonly ShellAppEntry[] = [];
let baseEntries: readonly ShellAppEntry[] = defaults;
let entries: readonly ShellAppEntry[] = defaults;
let urlOverrides: ReadonlyMap<string, string> = new Map();

/**
 * Adopts the app list Dispatch gave for the signed-in workspace and caches it for the next launch.
 * An unusable answer keeps the last good list. Returns the adopted workspace, or null.
 */
export function applyDispatchCatalog(value: unknown): WorkspaceDescriptor | null {
  const workspace = parseDispatchCatalog(value, true);
  if (!workspace) return null;
  setDesktopCatalog(workspace);
  try {
    globalThis.localStorage?.setItem(CATALOG_CACHE_KEY, JSON.stringify(cacheRows(workspace)));
  } catch {
    // Storage can be full or blocked; the list still applies for this session.
  }
  defaults = labsEntries();
  baseEntries = [...defaults, ...localEntries];
  setWorkspaceAppUrlOverrides(urlOverrides);
  return workspace;
}

/** The current Labs list in the shape the server's catalog takes. */
export function currentCatalogRows() {
  return cacheRows(desktopWorkspaces(true)[0]!);
}

export function setShowLabsApps(enabled: boolean): void {
  setDesktopLabsAppsEnabled(enabled);
  defaults = labsEntries();
  baseEntries = [...defaults, ...localEntries];
  setWorkspaceAppUrlOverrides(urlOverrides);
}

/** The entry for a server-addressed URL. A custom app's pane runs at its override, but the server still names it by
 * its production URL. */
export function workspaceAppEntryFor(baseUrl: string): ShellAppEntry | undefined {
  const direct = entries.find((entry) => entry.url === baseUrl);
  if (direct) return direct;
  const base = baseEntries.find((entry) => entry.url === baseUrl);
  return base && entries.find((entry) => entry.profileId === base.profileId);
}

export function setWorkspaceAppUrlOverrides(overrides: ReadonlyMap<string, string>): void {
  urlOverrides = overrides;
  entries = baseEntries.map((entry) => {
    const url = urlOverrides.get(entry.profileId);
    return url && url !== entry.url ? { ...entry, url } : entry;
  });
  for (const notify of listeners) notify();
}
const listeners = new Set<() => void>();
let stop: (() => void) | undefined;
export function workspaceAppEntries(): readonly ShellAppEntry[] {
  return entries;
}
export function subscribeWorkspaceApps(listener: () => void): () => void {
  listeners.add(listener);
  const bridge = (
    globalThis as typeof globalThis & { desktopBridge?: { workspaces?: WorkspaceBridge } }
  ).desktopBridge?.workspaces;
  if (!stop && bridge)
    stop = observeCatalog(bridge, (state) => {
      const local: ShellAppEntry[] = [];
      if (state.status === "ok")
        for (const row of state.rows) {
          if (
            row.metadata.connection.kind !== "local-private" ||
            (row.snapshot.status !== "ok" && row.snapshot.status !== "loading")
          )
            continue;
          for (const app of row.snapshot.apps) {
            if (!app.profileId) continue;
            local.push({
              workspaceId: row.metadata.connection.workspaceId,
              workspaceName: row.metadata.label,
              appId: app.id,
              displayName: app.name ?? app.id,
              source: "workspace-app",
              capabilities: ["preview"],
              profileId: app.profileId,
              url: app.url,
              ...(app.icon ? { icon: app.icon } : {}),
            });
          }
        }
      localEntries = local;
      baseEntries = [...defaults, ...local];
      setWorkspaceAppUrlOverrides(urlOverrides);
    });
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stop?.();
      stop = undefined;
    }
  };
}
export function useWorkspaceAppEntries(): readonly ShellAppEntry[] {
  return useSyncExternalStore(subscribeWorkspaceApps, workspaceAppEntries, () => defaults);
}
