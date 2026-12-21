import type { EditorTarget } from "./editorCompanion";
import { workspaceAppName } from "@agent-native/shell/appNames";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  LABS_WORKSPACE_ID,
  isPreviewWorkspaceApp,
  resolveWorkspaceApps,
  workspaceRpcAppId,
  type ShellAppEntry,
  type WorkspaceDescriptor,
} from "@agent-native/shell/appProfile";
import { useSyncExternalStore } from "react";

import { connectedWorkspacesStore } from "./connectedWorkspacesStore";
import { launcherEnabled } from "./launcherEnabled";

/** Built-in native Browser app: opens inside the same companion surface and dock as workspace apps. */
export const LOCAL_BROWSER_APP_ID = "browser";
export const LOCAL_BROWSER_APP_URL = "agent-native://browser";

export const isLocalBrowserAppUrl = (url: string | null | undefined): boolean =>
  url === LOCAL_BROWSER_APP_URL;

export const LOCAL_BROWSER_APP: CatalogApp = {
  app: LOCAL_BROWSER_APP_ID,
  name: "Browser",
  baseUrl: LOCAL_BROWSER_APP_URL,
  icon: "compass",
  workspaceId: LABS_WORKSPACE_ID,
  workspaceName: "Labs",
  ready: true,
};

export interface PhoneApp {
  readonly app: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly icon?: string;
  readonly workspaceId?: string;
  readonly workspaceName?: string;
}

export interface CatalogApp extends PhoneApp {
  readonly editor?: EditorTarget;
  readonly catalogId?: string;
  readonly preview?: boolean;
  readonly ready: boolean;
  /** Lets the app use the Duo's otherwise occluded top-right corner. */
  readonly supportsDuoEdgeToEdge?: boolean;
}

export interface WorkspaceAppGroup {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly origin?: string;
  readonly isLabs: boolean;
  readonly apps: ReadonlyArray<CatalogApp>;
}

export function splitPinnedWorkspaceApps(
  groups: ReadonlyArray<WorkspaceAppGroup>,
  pinnedIds: ReadonlyArray<string>,
  keepConnectedWorkspaces = false,
): {
  readonly pinnedApps: ReadonlyArray<CatalogApp>;
  readonly groups: ReadonlyArray<WorkspaceAppGroup>;
} {
  const appsById = new Map(
    groups.flatMap((group) => group.apps.map((app) => [app.app, app] as const)),
  );
  const pinnedSet = new Set(pinnedIds);
  return {
    pinnedApps: pinnedIds.flatMap((id) => {
      const app = appsById.get(id);
      return app ? [app] : [];
    }),
    groups: groups
      .map((group) => ({ ...group, apps: group.apps.filter((app) => !pinnedSet.has(app.app)) }))
      .filter((group) => group.apps.length > 0 || (keepConnectedWorkspaces && group.origin)),
  };
}

const toPhoneApp = (entry: ShellAppEntry): PhoneApp => ({
  app: workspaceRpcAppId(entry),
  name: workspaceAppName(entry),
  baseUrl: entry.url,
  ...(entry.icon ? { icon: entry.icon } : {}),
  workspaceId: entry.workspaceId,
  workspaceName: entry.workspaceName,
});

const DUO_EDGE_TO_EDGE_APP_IDS = new Set([
  "mail",
  "mail-2",
  "calendar",
  "calendar-2",
  "content",
  "content-2",
  "team-chat",
  "slack-2",
]);

// Dispatch reports availability across clients. Only list mobile workspace routes here.
const mobileWorkspaceApps = new Set([
  "mail",
  "mail-2",
  "calendar",
  "calendar-2",
  "content",
  "content-2",
  "team-chat",
  "slack-2",
  "tasks",
  "tasks-2",
  "merge",
  "merge-2",
  "meeting-notes",
  "meeting-notes-2",
  "decks-2",
  "analytics-2",
]);

export function visibleLauncherApps(
  apps: ReadonlyArray<CatalogApp>,
  { preview = launcherEnabled, browserEnabled = false } = {},
): ReadonlyArray<CatalogApp> {
  return apps.filter(({ app, catalogId, baseUrl, ready }) => {
    if (app === LOCAL_BROWSER_APP_ID)
      return preview && browserEnabled && ready && isLocalBrowserAppUrl(baseUrl);
    if (app === "dispatch" || app.endsWith(":dispatch") || catalogId === "dispatch") return false;
    return !preview || (ready && mobileWorkspaceApps.has(catalogId ?? app));
  });
}

const toCatalogApp = (entry: ShellAppEntry): CatalogApp => {
  const supportsDuoEdgeToEdge =
    DUO_EDGE_TO_EDGE_APP_IDS.has(entry.appId) ||
    (entry.catalogId !== undefined && DUO_EDGE_TO_EDGE_APP_IDS.has(entry.catalogId));
  return {
    ...toPhoneApp(entry),
    ready: true,
    ...(entry.catalogId ? { catalogId: entry.catalogId } : {}),
    preview: isPreviewWorkspaceApp(entry),
    ...(supportsDuoEdgeToEdge ? { supportsDuoEdgeToEdge: true } : {}),
  };
};

interface CatalogSnapshot {
  readonly revision: number;
  readonly allApps: ReadonlyArray<CatalogApp>;
  readonly readyApps: ReadonlyArray<CatalogApp>;
  readonly phoneApps: ReadonlyArray<PhoneApp>;
  readonly groups: ReadonlyArray<WorkspaceAppGroup>;
}

function loopbackOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("The iOS QA app URL must be an explicit loopback origin");
  }
  return url.origin;
}

let qaOrigins: Map<string, string | undefined> | undefined;

export function configureSimulatorQaCatalog(
  mail: string | undefined,
  calendar: string | undefined,
) {
  qaOrigins = new Map([
    ["mail", loopbackOrigin(mail)],
    ["calendar", loopbackOrigin(calendar)],
  ]);
  cachedSnapshot = buildCatalogSnapshot(connectedWorkspacesStore.getRevision());
}

function buildCatalogSnapshot(revision: number): CatalogSnapshot {
  const connected = connectedWorkspacesStore.getConnectedWorkspaces();
  const labsCatalog = connectedWorkspacesStore.getLabsWorkspace() ?? DESKTOP_WORKSPACES[0]!;
  const labs: WorkspaceDescriptor = qaOrigins
    ? {
        ...labsCatalog,
        apps: labsCatalog.apps.map((app) => {
          const origin = qaOrigins?.get(app.appId);
          return origin ? { ...app, origin, startPath: "/", source: "loopback-fixture" } : app;
        }),
      }
    : labsCatalog;
  const workspaces: ReadonlyArray<WorkspaceDescriptor> = [labs, ...connected];
  const allowlist = {
    origins: [
      ...DESKTOP_ORIGIN_ALLOWLIST.origins,
      ...connected.map((ws) => ws.origin),
      ...(qaOrigins ? [...qaOrigins.values()].filter((origin) => origin !== undefined) : []),
    ],
  };
  const entries = resolveWorkspaceApps(workspaces, allowlist).entries;
  const localBrowserEntry: CatalogApp = {
    ...LOCAL_BROWSER_APP,
    workspaceName: labs.displayName,
  };
  const all = [localBrowserEntry, ...entries.map(toCatalogApp)];
  const ready = all.filter((app) => app.ready);

  const byWorkspace = new Map<string, CatalogApp[]>();
  for (const app of ready) {
    const wsId = app.workspaceId ?? LABS_WORKSPACE_ID;
    const list = byWorkspace.get(wsId) ?? [];
    list.push(app);
    byWorkspace.set(wsId, list);
  }

  const groups: WorkspaceAppGroup[] = workspaces.flatMap((ws) => {
    const apps = byWorkspace.get(ws.workspaceId);
    if (!apps || apps.length === 0) return [];
    const connectedWs = connected.find((candidate) => candidate.workspaceId === ws.workspaceId);
    return [
      {
        workspaceId: ws.workspaceId,
        workspaceName: ws.displayName,
        ...(connectedWs ? { origin: connectedWs.origin } : {}),
        isLabs: ws.workspaceId === LABS_WORKSPACE_ID,
        apps,
      },
    ];
  });

  return {
    revision,
    allApps: all,
    readyApps: ready,
    phoneApps: ready,
    groups,
  };
}

let cachedSnapshot = buildCatalogSnapshot(-1);

function getSnapshot(): CatalogSnapshot {
  const revision = connectedWorkspacesStore.getRevision();
  if (cachedSnapshot.revision !== revision) {
    cachedSnapshot = buildCatalogSnapshot(revision);
  }
  return cachedSnapshot;
}

const initialSnapshot = getSnapshot();

/** Static Labs snapshot for backwards-compatible callers; prefer `getPhoneApps()` / `useReadyApps()`. */
export const phoneApps: ReadonlyArray<PhoneApp> = initialSnapshot.phoneApps;

/** Static Labs snapshot for backwards-compatible callers; prefer `getAllApps()` / `useAllApps()`. */
export const allApps: ReadonlyArray<CatalogApp> = initialSnapshot.allApps;

export const getAllApps = (): ReadonlyArray<CatalogApp> => getSnapshot().allApps;
export const getReadyApps = (): ReadonlyArray<CatalogApp> => getSnapshot().readyApps;
export const getPhoneApps = (): ReadonlyArray<PhoneApp> => getSnapshot().phoneApps;
export const getWorkspaceAppGroups = (): ReadonlyArray<WorkspaceAppGroup> => getSnapshot().groups;

export function useAllApps(): ReadonlyArray<CatalogApp> {
  return useSyncExternalStore(connectedWorkspacesStore.subscribe, getAllApps);
}

export function useReadyApps(): ReadonlyArray<CatalogApp> {
  return useSyncExternalStore(connectedWorkspacesStore.subscribe, getReadyApps);
}

export function useWorkspaceAppGroups(): ReadonlyArray<WorkspaceAppGroup> {
  return useSyncExternalStore(connectedWorkspacesStore.subscribe, getWorkspaceAppGroups);
}

export const isKnownAppId = (appId: string): boolean =>
  getSnapshot().allApps.some((candidate) => candidate.app === appId);

const stripTrailingSlash = (url: string) => url.replace(/\/+$/, "");

/** Only an app the catalog knows (Labs or a connected workspace) may be shown. */
export const findCatalogApp = (baseUrl: string): CatalogApp | undefined => {
  const normalized = stripTrailingSlash(baseUrl);
  return getSnapshot().allApps.find(
    (candidate) =>
      candidate.baseUrl === baseUrl || stripTrailingSlash(candidate.baseUrl) === normalized,
  );
};

export const findCatalogAppById = (appId: string): CatalogApp | undefined =>
  getSnapshot().allApps.find((candidate) => candidate.app === appId);

const PINNED_APP_IDS = ["mail", "calendar", "content", "team-chat"];

export const pinnedApps: ReadonlyArray<CatalogApp> = PINNED_APP_IDS.flatMap((id) => {
  const app = allApps.find((candidate) => candidate.app === id);
  return app ? [app] : [];
});
