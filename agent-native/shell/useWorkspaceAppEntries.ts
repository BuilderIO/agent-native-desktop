import { useSyncExternalStore } from "react";
import { observeCatalog, type WorkspaceBridge } from "./workspaceCatalog";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  desktopWorkspaces,
  parseDispatchCatalog,
  parseWorkspaceDispatchCatalog,
  LABS_ORIGIN,
  withDispatchPane,
  resolveWorkspaceApps,
  workspaceRpcAppId,
  setDesktopCatalog,
  LABS_WORKSPACE_ID,
  isBuilderOnlyLabsApp,
  withoutBuilderOnlyLabsApps,
  type WorkspaceDescriptor,
  type ShellAppEntry,
} from "./appProfile";

import {
  appPinKey,
  getConnectedWorkspaces,
  getPinnedAppKeys,
  subscribeWorkspacePreferences,
  updateConnectedWorkspace,
} from "./connectedWorkspaces";
import { syncHostedWorkspaces } from "./workspaceConnection";
import { getWorkspaceAccount } from "./workspaceAccount";
import { appUrlOverrideGuardActive } from "./appUrlOverrides";

const CATALOG_CACHE_KEY = "agent-native:dispatch-catalog:v1";

/** Dispatch's rows reduced to what `parseDispatchCatalog` reads, so the cache goes through the same checks. */
const cacheRows = (workspace: WorkspaceDescriptor) =>
  workspace.apps
    .filter(
      (app) => workspace.workspaceId !== LABS_WORKSPACE_ID || !isBuilderOnlyLabsApp(app.catalogId),
    )
    .map((app) => ({
      path: app.startPath,
      name: app.displayName,
      ...(app.icon ? { icon: app.icon } : {}),
    }));
/** The server's rows plus what only this client shows, so a cached launch keeps descriptions. */
const storedRows = (workspace: WorkspaceDescriptor) =>
  cacheRows(workspace).map((row) => {
    const description = workspace.apps.find((app) => app.startPath === row.path)?.description;
    return description ? { ...row, description } : row;
  });

function readCachedCatalog(): WorkspaceDescriptor | null {
  try {
    const raw = globalThis.localStorage?.getItem(CATALOG_CACHE_KEY);
    return raw ? parseDispatchCatalog(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

const cachedCatalog = readCachedCatalog();
setDesktopCatalog(cachedCatalog);
// True once a signed-in Dispatch list (live or cached) replaces the apps that ship with Desktop.
let dispatchCatalogApplied = cachedCatalog !== null;
const labsEntries = () =>
  resolveWorkspaceApps(withDispatchPane(desktopWorkspaces()), DESKTOP_ORIGIN_ALLOWLIST).entries;
const smokeOverrides =
  (
    globalThis as typeof globalThis & {
      desktopBridge?: { smokeAppUrlOverrides?: Record<string, string> };
    }
  ).desktopBridge?.smokeAppUrlOverrides ?? {};
const smokeOnly = appUrlOverrideGuardActive(Object.keys(smokeOverrides).length ? "set" : "");
export function filterSmokeWorkspaceApps<T extends ShellAppEntry>(
  apps: readonly T[],
  overrides: Readonly<Record<string, string>>,
  active: boolean,
): readonly T[] {
  return active
    ? apps
        .filter((entry) => Object.hasOwn(overrides, workspaceRpcAppId(entry)))
        .map((entry) => ({ ...entry, url: overrides[workspaceRpcAppId(entry)]! }))
    : apps;
}

export function filterObservedWorkspaceApps<T extends ShellAppEntry>(
  apps: readonly T[],
  overrides: Readonly<Record<string, string>> = smokeOverrides,
  active = smokeOnly,
) {
  return filterSmokeWorkspaceApps(apps, overrides, active);
}

// Keep existing links and integrations available without advertising these Labs apps.
const hiddenLabsApps = new Set([
  "dispatch",
  "analytics",
  "meeting-notes",
  "meetings",
  "voice",
  "dictation",
  "forms",
]);

let defaults = filterSmokeWorkspaceApps(labsEntries(), smokeOverrides, smokeOnly);
let localEntries: readonly ShellAppEntry[] = [];
let baseEntries: readonly ShellAppEntry[] = defaults;
let allEntries: readonly ShellAppEntry[] = defaults;
let entries: readonly ShellAppEntry[] = [];
let urlOverrides: ReadonlyMap<string, string> = new Map(Object.entries(smokeOverrides));
const hostUrlOverride = (entry: ShellAppEntry) =>
  (
    globalThis as typeof globalThis & {
      desktopBridge?: { getAppUrlOverride?: (app: string) => string | null };
    }
  ).desktopBridge?.getAppUrlOverride?.(workspaceRpcAppId(entry));

/**
 * Adopts the app list Dispatch gave for the signed-in workspace and caches it for the next launch.
 * An unusable answer keeps public apps available and drops session-only entries.
 */
export function applyDispatchCatalog(value: unknown): WorkspaceDescriptor | null {
  const workspace = parseDispatchCatalog(value, true);
  const current = desktopWorkspaces()[0]!;
  if (!workspace && !current.apps.some((app) => isBuilderOnlyLabsApp(app.catalogId))) return null;
  setDesktopCatalog(workspace ?? withoutBuilderOnlyLabsApps(current));
  dispatchCatalogApplied = workspace !== null;
  try {
    if (workspace)
      globalThis.localStorage?.setItem(CATALOG_CACHE_KEY, JSON.stringify(storedRows(workspace)));
  } catch {
    // Storage can be full or blocked; the list still applies for this session.
  }
  defaults = filterSmokeWorkspaceApps(labsEntries(), smokeOverrides, smokeOnly);
  baseEntries = [...defaults, ...filterSmokeWorkspaceApps(localEntries, smokeOverrides, smokeOnly)];
  setWorkspaceAppUrlOverrides(urlOverrides);
  return workspace;
}

/** Clears cached private/builder Labs catalog rows when the Labs account explicitly signs out. */
export function clearSignedOutLabsCatalog(): void {
  try {
    globalThis.localStorage?.removeItem(CATALOG_CACHE_KEY);
  } catch {
    // Storage can be blocked; still drop session-only entries in memory.
  }
  applyDispatchCatalog(null);
}

/** The current Labs list in the shape the server's catalog takes. */
export function currentCatalogRows() {
  return cacheRows(desktopWorkspaces()[0]!);
}

export function currentWorkspaceCatalogInput() {
  const labsAccount = getWorkspaceAccount(LABS_ORIGIN);
  return {
    apps: currentCatalogRows(),
    sessionPanePaths: desktopWorkspaces()[0]!
      .apps.filter((app) => isBuilderOnlyLabsApp(app.catalogId))
      .map((app) => app.startPath),
    ...(labsAccount === undefined ? {} : { account: labsAccount }),
    workspaces: getConnectedWorkspaces().map((workspace) => {
      const account = getWorkspaceAccount(workspace.origin);
      return {
        origin: workspace.origin,
        workspaceId: workspace.workspaceId,
        displayName: workspace.displayName,
        ...(account === undefined ? {} : { account }),
        apps: cacheRows(workspace),
      };
    }),
  };
}

export function applyWorkspaceDispatchCatalog(value: unknown, entry: ShellAppEntry): boolean {
  const origin = new URL(entry.url).origin;
  if (origin === LABS_ORIGIN) return applyDispatchCatalog(value) !== null;
  const saved = getConnectedWorkspaces().find((workspace) => workspace.origin === origin);
  if (!saved) return false;
  const catalog = parseWorkspaceDispatchCatalog(value, saved);
  if (!catalog || catalog.apps.length === 0) return false;
  const dispatch = saved.apps.find((app) => app.appId === "dispatch");
  updateConnectedWorkspace({
    ...saved,
    apps: [
      ...catalog.apps.filter((app) => app.appId !== "dispatch"),
      ...(dispatch ? [dispatch] : []),
    ],
  });
  return true;
}

/** Resolve a server-addressed installation even when its pane runs at a local override. */
export function workspaceAppEntryFor(baseUrl: string, app?: string): ShellAppEntry | undefined {
  const matchingProfiles = new Set(
    [...baseEntries, ...allEntries]
      .filter(
        (entry) => entry.url === baseUrl && (app === undefined || workspaceRpcAppId(entry) === app),
      )
      .map((entry) => entry.profileId),
  );
  if (matchingProfiles.size !== 1) return undefined;
  return allEntries.find((entry) => matchingProfiles.has(entry.profileId));
}

export function setWorkspaceAppUrlOverrides(overrides: ReadonlyMap<string, string>): void {
  urlOverrides = overrides;
  const pins = getPinnedAppKeys();
  allEntries = baseEntries
    .map((entry) => {
      const url = hostUrlOverride(entry) ?? urlOverrides.get(entry.profileId);
      return url && url !== entry.url ? { ...entry, url } : entry;
    })
    .toSorted((a, b) => {
      const left = pins.indexOf(appPinKey(a));
      const right = pins.indexOf(appPinKey(b));
      return (left < 0 ? Infinity : left) - (right < 0 ? Infinity : right);
    });
  entries = allEntries.filter(
    (entry) => entry.workspaceId !== LABS_WORKSPACE_ID || !hiddenLabsApps.has(entry.appId),
  );
  for (const notify of listeners) notify();
}
const listeners = new Set<() => void>();
setWorkspaceAppUrlOverrides(urlOverrides);
// Local workspace apps arrive after the first paint. Without a desktop bridge there is nothing to wait for.
let observed = !(
  globalThis as typeof globalThis & { desktopBridge?: { workspaces?: WorkspaceBridge } }
).desktopBridge?.workspaces;
let stop: (() => void) | undefined;
export function workspaceAppEntries(): readonly ShellAppEntry[] {
  return entries;
}
/** Every address an app answers links at: where its pane runs now, then its original deployment. */
export function workspaceAppLinkEntries(): readonly ShellAppEntry[] {
  return [...allEntries, ...baseEntries];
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
      baseEntries = [...defaults, ...filterObservedWorkspaceApps(local)];
      observed = true;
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
  return useSyncExternalStore(subscribeWorkspaceApps, workspaceAppEntries, workspaceAppEntries);
}

/**
 * True once the desktop has reported its local apps and the only apps listed are the ones that ship
 * with it: no Dispatch catalog, no connected workspace and no local workspace app.
 */
export function useBundledWorkspaceAppsOnly(): boolean {
  const read = () =>
    observed &&
    !dispatchCatalogApplied &&
    localEntries.length === 0 &&
    getConnectedWorkspaces().length === 0;
  return useSyncExternalStore(subscribeWorkspaceApps, read, read);
}

export function useInstalledWorkspaceAppEntries(): readonly ShellAppEntry[] {
  const read = () => allEntries;
  return useSyncExternalStore(subscribeWorkspaceApps, read, read);
}

let catalogOrder: { from: readonly ShellAppEntry[] | null; ordered: readonly ShellAppEntry[] } = {
  from: null,
  ordered: [],
};
/** The same apps in workspace and catalogue order, before pinned apps move to the front. */
export function workspaceAppCatalogEntries(): readonly ShellAppEntry[] {
  if (catalogOrder.from !== entries) {
    const byProfile = new Map(entries.map((entry) => [entry.profileId, entry]));
    catalogOrder = {
      from: entries,
      ordered: baseEntries.flatMap((entry) => byProfile.get(entry.profileId) ?? []),
    };
  }
  return catalogOrder.ordered;
}
export function useWorkspaceAppCatalogEntries(): readonly ShellAppEntry[] {
  return useSyncExternalStore(
    subscribeWorkspaceApps,
    workspaceAppCatalogEntries,
    workspaceAppCatalogEntries,
  );
}

let lastConnectedWorkspaces = getConnectedWorkspaces();
subscribeWorkspacePreferences(() => {
  defaults = filterSmokeWorkspaceApps(labsEntries(), smokeOverrides, smokeOnly);
  baseEntries = [...defaults, ...filterSmokeWorkspaceApps(localEntries, smokeOverrides, smokeOnly)];
  setWorkspaceAppUrlOverrides(urlOverrides);
  const connected = getConnectedWorkspaces();
  if (connected !== lastConnectedWorkspaces) {
    lastConnectedWorkspaces = connected;
    void syncHostedWorkspaces().catch(() => undefined);
  }
});
void syncHostedWorkspaces().catch(() => undefined);
