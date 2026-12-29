import type { PreviewOpenInput } from "@t3tools/contracts/preview";
import { fallbackAppIconKey } from "./appIconKeys.ts";

const PROFILE_PREFIX = "anapp";
const SAFE_ID = /^[A-Za-z0-9._-]{1,20}$/;
const SAFE_PATH = /^\/(?:[A-Za-z0-9._~/-]*)$/;

export type AppCapability = "preview" | "native-read";
export type AppSource = "loopback-fixture" | "crm-beta" | "workspace-app";

export interface AppDescriptor {
  readonly appId: string;
  readonly displayName: string;
  readonly origin: string;
  readonly startPath: string;
  readonly capabilities: ReadonlyArray<AppCapability>;
  readonly source: AppSource;
  readonly icon?: string;
  readonly catalogId?: string;
  /** One line under the app's name on the home grid; absent when the workspace gives none. */
  readonly description?: string;
}

// Delivered to the app guest from Desktop settings, without a Dispatch account override.
export const GUEST_STARTER_APPS = {
  "clips-copy-chapters": "clips",
  "clips-loop-selection": "clips",
  "design-stress-text": "design",
  "design-check-tap-zones": "design",
} as const;

export interface WorkspaceDescriptor {
  readonly workspaceId: string;
  readonly displayName: string;
  readonly apps: ReadonlyArray<AppDescriptor>;
}

export interface ConnectedWorkspace extends WorkspaceDescriptor {
  readonly origin: string;
}

export interface AppOriginAllowlist {
  readonly origins: ReadonlyArray<string>;
}

export interface ShellAppEntry {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly appId: string;
  readonly displayName: string;
  readonly source: AppSource;
  readonly capabilities: ReadonlyArray<AppCapability>;
  readonly profileId: string;
  readonly url: string;
  readonly icon?: string;
  readonly catalogId?: string;
  readonly description?: string;
}

export type OriginCheck =
  | { readonly ok: true; readonly origin: string }
  | {
      readonly ok: false;
      readonly reason: "malformed-origin" | "credentials-in-origin" | "origin-not-allowed";
    };

export type AppEntryRejectionReason =
  | "invalid-descriptor"
  | "malformed-origin"
  | "credentials-in-origin"
  | "origin-not-allowed"
  | "unsafe-start-path";

export type ResolveAppEntryResult =
  | { readonly ok: true; readonly entry: ShellAppEntry }
  | { readonly ok: false; readonly reason: AppEntryRejectionReason };

export interface ResolvedWorkspaceApps {
  readonly entries: ReadonlyArray<ShellAppEntry>;
  readonly rejected: ReadonlyArray<{
    readonly workspaceId: string;
    readonly appId: string;
    readonly reason: AppEntryRejectionReason;
  }>;
}

function assertSafeId(value: string, label: string): void {
  if (!SAFE_ID.test(value) || value === "." || value === "..") {
    throw new Error(`${label} must be 1-20 ASCII letters, digits, dots, underscores, or hyphens`);
  }
}

/** Length prefixes make the encoding unambiguous; bounds keep it within BrowserProfileId. */
export function encodeAppProfileId(workspaceId: string, appId: string): string {
  assertSafeId(workspaceId, "workspaceId");
  assertSafeId(appId, "appId");
  const encoded = `${PROFILE_PREFIX}-${workspaceId.length}-${workspaceId}-${appId.length}-${appId}`;
  if (encoded.length > 64) throw new Error("app profile id exceeds BrowserProfileId limit");
  return encoded;
}

export function isConnectedWorkspaceId(workspaceId: string): boolean {
  return workspaceId.startsWith("ws-");
}

export function workspaceRpcAppId(entry: Pick<ShellAppEntry, "workspaceId" | "appId">): string {
  return isConnectedWorkspaceId(entry.workspaceId)
    ? `${entry.workspaceId}:${entry.appId}`
    : entry.appId;
}

export function shellAppKey(entry: Pick<ShellAppEntry, "workspaceId" | "appId">): string {
  return JSON.stringify([entry.workspaceId, entry.appId]);
}

const pendingShellAppOpens = new Set<string>();
export function claimShellAppOpen(threadKey: string, entry: ShellAppEntry): boolean {
  const key = JSON.stringify([threadKey, shellAppKey(entry)]);
  if (pendingShellAppOpens.has(key)) return false;
  pendingShellAppOpens.add(key);
  return true;
}
export function releaseShellAppOpen(threadKey: string, entry: ShellAppEntry): void {
  pendingShellAppOpens.delete(JSON.stringify([threadKey, shellAppKey(entry)]));
}

function normalizeAllowedOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (!(url.protocol === "http:" || url.protocol === "https:")) return null;
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function checkAppOrigin(origin: string, allowlist: AppOriginAllowlist): OriginCheck {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return { ok: false, reason: "malformed-origin" };
  }
  if (url.username || url.password) return { ok: false, reason: "credentials-in-origin" };
  if (
    !(url.protocol === "http:" || url.protocol === "https:") ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    return { ok: false, reason: "malformed-origin" };
  }
  const allowed = allowlist.origins.some(
    (candidate) => normalizeAllowedOrigin(candidate) === url.origin,
  );
  return allowed ? { ok: true, origin: url.origin } : { ok: false, reason: "origin-not-allowed" };
}

export function resolveAppPath(startPath: string): string | null {
  if (!SAFE_PATH.test(startPath) || startPath.startsWith("//")) return null;
  const segments = startPath.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) return null;
  return startPath;
}

export function resolveAppUrl(app: AppDescriptor, allowlist: AppOriginAllowlist): string | null {
  const origin = checkAppOrigin(app.origin, allowlist);
  const path = resolveAppPath(app.startPath);
  if (!origin.ok || path === null) return null;
  return new URL(path, origin.origin).toString();
}

export function resolveAppEntry(
  workspace: WorkspaceDescriptor,
  app: AppDescriptor,
  allowlist: AppOriginAllowlist,
): ResolveAppEntryResult {
  try {
    assertSafeId(workspace.workspaceId, "workspaceId");
    assertSafeId(app.appId, "appId");
  } catch {
    return { ok: false, reason: "invalid-descriptor" };
  }
  if (!workspace.displayName.trim() || !app.displayName.trim()) {
    return { ok: false, reason: "invalid-descriptor" };
  }
  if (
    !["loopback-fixture", "crm-beta", "workspace-app"].includes(app.source) ||
    !app.capabilities.every(
      (capability) => capability === "preview" || capability === "native-read",
    )
  ) {
    return { ok: false, reason: "invalid-descriptor" };
  }
  const origin = checkAppOrigin(app.origin, allowlist);
  if (!origin.ok) {
    return {
      ok: false,
      reason:
        origin.reason === "credentials-in-origin"
          ? "credentials-in-origin"
          : origin.reason === "origin-not-allowed"
            ? "origin-not-allowed"
            : "malformed-origin",
    };
  }
  const path = resolveAppPath(app.startPath);
  if (path === null) return { ok: false, reason: "unsafe-start-path" };
  return {
    ok: true,
    entry: {
      workspaceId: workspace.workspaceId,
      workspaceName: workspace.displayName,
      appId: app.appId,
      displayName: app.displayName,
      source: app.source,
      capabilities: app.capabilities,
      profileId: encodeAppProfileId(workspace.workspaceId, app.appId),
      url: new URL(path, origin.origin).toString(),
      ...(app.icon ? { icon: app.icon } : {}),
      ...(app.catalogId ? { catalogId: app.catalogId } : {}),
      ...(app.description ? { description: app.description } : {}),
    },
  };
}

export function resolveWorkspaceApps(
  workspaces: ReadonlyArray<WorkspaceDescriptor>,
  allowlist: AppOriginAllowlist,
): ResolvedWorkspaceApps {
  const entries: ShellAppEntry[] = [];
  const rejected: ResolvedWorkspaceApps["rejected"][number][] = [];
  for (const workspace of workspaces) {
    for (const app of workspace.apps) {
      const result = resolveAppEntry(workspace, app, allowlist);
      if (result.ok) entries.push(result.entry);
      else
        rejected.push({
          workspaceId: workspace.workspaceId,
          appId: app.appId,
          reason: result.reason,
        });
    }
  }
  return { entries, rejected };
}

export function toPreviewOpenFields(
  entry: ShellAppEntry,
  threadId: PreviewOpenInput["threadId"],
): Pick<PreviewOpenInput, "threadId"> & { url: string; profileId: string } {
  return { threadId, url: entry.url, profileId: entry.profileId };
}

export const LOOPBACK_FIXTURE_ORIGIN = "http://127.0.0.1:4173";
export const LABS_ORIGIN = "https://labs.agent-native.com";

export const CRM_BETA_ORIGIN = "https://beta.crm-2.agent-native.com";

export const PROOF_ORIGIN_ALLOWLIST: AppOriginAllowlist = {
  origins: [LOOPBACK_FIXTURE_ORIGIN, CRM_BETA_ORIGIN],
};

export const SYNTHETIC_WORKSPACES: ReadonlyArray<WorkspaceDescriptor> = [
  {
    workspaceId: "default",
    displayName: "Default",
    apps: [
      {
        appId: "crm",
        displayName: "CRM",
        origin: LOOPBACK_FIXTURE_ORIGIN,
        startPath: "/apps/crm",
        capabilities: ["preview"],
        source: "loopback-fixture",
      },
      {
        appId: "tasks",
        displayName: "Tasks",
        origin: LOOPBACK_FIXTURE_ORIGIN,
        startPath: "/apps/tasks",
        capabilities: ["preview"],
        source: "loopback-fixture",
      },
    ],
  },
  {
    workspaceId: "second",
    displayName: "Second synthetic workspace",
    apps: [
      {
        appId: "crm",
        displayName: "CRM second workspace",
        origin: LOOPBACK_FIXTURE_ORIGIN,
        startPath: "/apps/crm",
        capabilities: ["preview"],
        source: "loopback-fixture",
      },
    ],
  },
  {
    workspaceId: "proof-beta",
    displayName: "Beta",
    apps: [
      {
        appId: "crm",
        displayName: "CRM",
        origin: CRM_BETA_ORIGIN,
        startPath: "/",
        capabilities: ["preview"],
        source: "crm-beta",
      },
    ],
  },
];

export const LABS_WORKSPACE_ID = "beta";
export const LABS_WORKSPACE_NAME = "Agent Native";

const PREVIEW_CATALOG_IDS = new Set(["tasks-2", "merge-2"]);
const BUILDER_CATALOG_IDS = new Set([
  "analytics",
  "brain",
  "decks",
  "slides",
  "meetings",
  "meeting-notes",
  "dictation",
  "voice",
]);
const PAUSED_CATALOG_IDS = new Set([
  "automations",
  "crm",
  "gtm",
  "social",
  "product-analytics",
  "journeys",
  "scheduling",
  "forum",
  "forums",
]);

export function isBuilderOnlyLabsApp(catalogId: string | undefined): boolean {
  return BUILDER_CATALOG_IDS.has((catalogId ?? "").replace(/-2$/, ""));
}

export function withoutBuilderOnlyLabsApps(workspace: WorkspaceDescriptor): WorkspaceDescriptor {
  return {
    ...workspace,
    apps: workspace.apps.filter((app) => !isBuilderOnlyLabsApp(app.catalogId)),
  };
}

function allowedLabsCatalogId(id: string, builder: boolean): boolean {
  return !PAUSED_CATALOG_IDS.has(id.replace(/-2$/, "")) && (builder || !isBuilderOnlyLabsApp(id));
}

/** Read Labs membership from the signed-in pane without passing session details to the host. */
export function workspaceCatalogReadScript(path: string, labs: boolean): string {
  const catalog = `fetch(${JSON.stringify(path)}, { credentials: "same-origin", headers: { accept: "application/json" } }).then(r => r.ok ? r.json() : null, () => null)`;
  if (!labs) return catalog;
  return `Promise.all([${catalog}, fetch("/dispatch/_agent-native/auth/session", { credentials: "same-origin" }).then(r => r.ok ? r.json() : null).catch(() => null)]).then(([apps, session]) => ({
    apps: Array.isArray(apps) ? apps : apps?.apps,
    builder: typeof session?.email === "string" && /^[^@\\s]+@builder\\.io$/i.test(session.email.trim())
  }))`;
}

export function isPreviewWorkspaceApp(app: {
  readonly workspaceId: string;
  readonly catalogId?: string;
}): boolean {
  return app.workspaceId === LABS_WORKSPACE_ID && PREVIEW_CATALOG_IDS.has(app.catalogId ?? "");
}

/** Labs apps the desktop already knew: Dispatch's id -> the stable app id, name and icon used here. */
const KNOWN_LABS_APPS: ReadonlyArray<readonly [string, string, string, string]> = [
  ["mail-2", "mail", "Mail", "mail"],
  ["calendar-2", "calendar", "Calendar", "calendar"],
  ["content-2", "content", "Docs", "file"],
  ["slack-2", "team-chat", "Team Chat", "hash"],
  ["clips", "clips", "Clips", "video"],
  ["design", "design", "Design", "palette"],
  ["tasks-2", "tasks", "Tasks", "checklist"],
  ["merge-2", "merge", "Merge", "git-pull-request"],
  ["analytics-2", "analytics", "Analytics", "chart-bar"],
  ["meeting-notes-2", "meeting-notes", "Meetings", "notes"],
  ["voice-2", "voice", "Dictation", "microphone"],
  ["decks-2", "slides", "Decks", "presentation"],
  ["brain-2", "brain", "Brain", "brain"],
  ["forms-2", "forms", "Forms", "forms"],
];
/** OAuth runs in the Electron main process, outside the signed-in renderer catalog. */
export const BUILDER_LABS_MOUNT_PATHS = KNOWN_LABS_APPS.filter(([catalogId]) =>
  isBuilderOnlyLabsApp(catalogId),
).map(([catalogId]) => `/${catalogId}`);

/** Shown when Dispatch gives a Labs app no description of its own. */
const KNOWN_LABS_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "mail-2": "Inbox and replies",
  "calendar-2": "Meetings and scheduling",
  "content-2": "Documents and notes",
  "tasks-2": "Tasks and to-dos",
  "merge-2": "GitHub pull requests, reviews, and notifications",
  "slack-2": "Channels and messages",
  "analytics-2": "Dashboards and data",
  "meeting-notes-2": "Notes and recordings",
  "voice-2": "Voice to text",
  clips: "Screen recordings",
  "decks-2": "Decks and presentations",
  design: "Screens and prototypes",
  "brain-2": "Company decisions",
  "forms-2": "Forms and responses",
  dispatch: "Chat across your apps",
};
const KNOWN_ICONS: Readonly<Record<string, string>> = {
  "forms-2": "forms",
  "slack-2": "hash",
  "brain-2": "brain",
};

const labsApp = (
  catalogId: string,
  appId: string,
  displayName: string,
  icon: string | undefined,
): AppDescriptor => ({
  appId,
  displayName,
  ...(icon ? { icon } : {}),
  catalogId,
  ...(KNOWN_LABS_DESCRIPTIONS[catalogId]
    ? { description: KNOWN_LABS_DESCRIPTIONS[catalogId] }
    : {}),
  origin: LABS_ORIGIN,
  startPath: `/${catalogId}`,
  capabilities: ["preview"],
  source: "workspace-app",
});

/** Offline and first-launch fallback only; the live list comes from Dispatch (`parseDispatchCatalog`). */
export const DESKTOP_WORKSPACES: ReadonlyArray<WorkspaceDescriptor> = [
  {
    workspaceId: LABS_WORKSPACE_ID,
    displayName: LABS_WORKSPACE_NAME,
    apps: KNOWN_LABS_APPS.filter(([id]) => allowedLabsCatalogId(id, false)).map(
      ([catalogId, appId, displayName, icon]) => labsApp(catalogId, appId, displayName, icon),
    ),
  },
];

export function sessionPaneWorkspace(paths: readonly string[]): WorkspaceDescriptor {
  return {
    ...DESKTOP_WORKSPACES[0]!,
    apps: KNOWN_LABS_APPS.filter(
      ([id]) => isBuilderOnlyLabsApp(id) && paths.includes(`/${id}`),
    ).map(([id, app, name, icon]) => labsApp(id, app, name, icon)),
  };
}

/** Electron needs fixed routes for its native integrations before the launcher knows the account. */
export const DESKTOP_NATIVE_WORKSPACES: ReadonlyArray<WorkspaceDescriptor> = DESKTOP_WORKSPACES.map(
  (workspace) => ({
    ...workspace,
    apps: [
      ...workspace.apps,
      ...KNOWN_LABS_APPS.filter(([id]) => id === "meeting-notes-2" || id === "voice-2").map(
        ([catalogId, appId, displayName, icon]) => labsApp(catalogId, appId, displayName, icon),
      ),
    ],
  }),
);

/**
 * Dispatch never lists itself, but "show my apps" opens its /apps pane, so the shell adds it to the
 * panes it can open. The agent's installed-app list stays Dispatch's own answer.
 */
export function withDispatchPane(
  workspaces: ReadonlyArray<WorkspaceDescriptor>,
): ReadonlyArray<WorkspaceDescriptor> {
  return workspaces.map((workspace) =>
    workspace.workspaceId !== LABS_WORKSPACE_ID ||
    workspace.apps.some((app) => app.catalogId === "dispatch")
      ? workspace
      : {
          ...workspace,
          apps: [...workspace.apps, labsApp("dispatch", "dispatch", "Dispatch", "apps")],
        },
  );
}

const CATALOG_ID = /^[a-z0-9][a-z0-9-]{0,19}$/;
/** Labs copies replaced by the real app in another workspace; a cached Labs list must not shadow it. */
const SUPERSEDED_LABS_CATALOG_IDS = new Set(["fleet-2"]);

/**
 * Reads Dispatch's `list-workspace-apps` answer into the Labs workspace. Known apps keep their app
 * id so routing, guides and saved layouts stay put; every app is pinned to the Labs origin at its
 * own mount path, so Dispatch can name apps but never point the desktop at another site.
 * Null when the answer is not a usable list.
 */
export function parseDispatchCatalog(value: unknown, live = false): WorkspaceDescriptor | null {
  const workspace = parseWorkspaceDispatchCatalog(
    value,
    {
      origin: LABS_ORIGIN,
      workspaceId: LABS_WORKSPACE_ID,
      displayName: LABS_WORKSPACE_NAME,
    },
    live &&
      typeof value === "object" &&
      value !== null &&
      "builder" in value &&
      value.builder === true,
  );
  return workspace;
}

export function parseWorkspaceDispatchCatalog(
  value: unknown,
  workspace: Pick<ConnectedWorkspace, "origin" | "workspaceId" | "displayName">,
  builder = false,
): WorkspaceDescriptor | null {
  if (normalizeAllowedOrigin(workspace.origin) === null) return null;
  const isLabs = workspace.origin === LABS_ORIGIN;
  const rows = Array.isArray(value)
    ? value
    : value && typeof value === "object" && Array.isArray((value as { apps?: unknown }).apps)
      ? (value as { apps: unknown[] }).apps
      : null;
  if (!rows) return null;
  const known = new Map(KNOWN_LABS_APPS.map((row) => [row[0], row] as const));
  const reserved = new Set(KNOWN_LABS_APPS.map((row) => row[1]));
  const taken = new Set<string>();
  const apps: AppDescriptor[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const app = row as Record<string, unknown>;
    if (app.isDispatch === true || app.archived === true) continue;
    if (app.status !== undefined && app.status !== "ready") continue;
    const path = typeof app.path === "string" ? app.path : "";
    const catalogId = path.replace(/^\//, "");
    if (
      !path.startsWith("/") ||
      !CATALOG_ID.test(catalogId) ||
      catalogId === "dispatch" ||
      (isLabs &&
        (SUPERSEDED_LABS_CATALOG_IDS.has(catalogId) || !allowedLabsCatalogId(catalogId, builder)))
    )
      continue;
    const match = isLabs ? known.get(catalogId) : undefined;
    const stripped = catalogId.replace(/-2$/, "");
    const appId = isLabs
      ? (match?.[1] ?? (!reserved.has(stripped) && !taken.has(stripped) ? stripped : catalogId))
      : catalogId;
    if (taken.has(appId)) continue;
    const rawName = typeof app.name === "string" ? app.name.trim().slice(0, 60) : "";
    const name =
      isLabs && catalogId === "slack-2" && rawName.toLowerCase() === "chat"
        ? (match?.[2] ?? "Team Chat")
        : rawName;
    const icon =
      match?.[3] ??
      (isLabs ? KNOWN_ICONS[catalogId] : undefined) ??
      (typeof app.icon === "string" && app.icon.trim() ? app.icon.trim() : undefined) ??
      fallbackAppIconKey(catalogId);
    const description =
      (typeof app.description === "string" ? app.description.trim().slice(0, 120) : "") ||
      (isLabs ? KNOWN_LABS_DESCRIPTIONS[catalogId] : undefined);
    taken.add(appId);
    apps.push({
      appId,
      displayName: name || match?.[2] || catalogId,
      ...(icon ? { icon } : {}),
      catalogId,
      ...(description ? { description } : {}),
      origin: workspace.origin,
      startPath: `/${catalogId}`,
      capabilities: ["preview"],
      source: "workspace-app",
    });
  }
  if (apps.length === 0) return null;
  // Labs apps open in the order Desktop leads with, so the core apps stay on the first launcher row
  // whatever order Dispatch lists them in; apps Desktop does not know keep Dispatch's order after them.
  const knownOrder = new Map(KNOWN_LABS_APPS.map(([catalogId], index) => [catalogId, index]));
  const rank = (app: AppDescriptor) => knownOrder.get(app.catalogId ?? "") ?? knownOrder.size;
  return {
    workspaceId: workspace.workspaceId,
    displayName: workspace.displayName,
    apps: isLabs ? apps.toSorted((a, b) => rank(a) - rank(b)) : apps,
  };
}

/** The workspace and app a profile id names, from its encoding alone, so any catalog app resolves. */
function decodeAppProfileId(
  profileId: string,
): { readonly workspaceId: string; readonly appId: string } | undefined {
  const prefix = `${PROFILE_PREFIX}-`;
  if (!profileId.startsWith(prefix)) return undefined;
  const rest = profileId.slice(prefix.length);
  const wsDash = rest.indexOf("-");
  const wsLength = Number(rest.slice(0, wsDash));
  if (!(wsDash > 0 && Number.isInteger(wsLength) && wsLength > 0)) return undefined;
  const workspaceId = rest.slice(wsDash + 1, wsDash + 1 + wsLength);
  if (
    workspaceId.length !== wsLength ||
    !SAFE_ID.test(workspaceId) ||
    rest[wsDash + 1 + wsLength] !== "-"
  )
    return undefined;
  const appPart = rest.slice(wsDash + 2 + wsLength);
  const appDash = appPart.indexOf("-");
  const appId = appPart.slice(appDash + 1);
  return appDash > 0 && Number(appPart.slice(0, appDash)) === appId.length && SAFE_ID.test(appId)
    ? { workspaceId, appId }
    : undefined;
}

let currentLabsWorkspace: WorkspaceDescriptor = DESKTOP_WORKSPACES[0]!;
let connectedWorkspaces: readonly ConnectedWorkspace[] = [];

export function normalizeWorkspaceOrigin(input: string): string {
  const value = input.trim();
  if (!value || /\s/.test(value) || value.startsWith("/")) throw new Error("invalid-workspace-url");
  let url: URL;
  try {
    url = new URL(value.includes("://") ? value : `https://${value}`);
  } catch {
    throw new Error("invalid-workspace-url");
  }
  if (!["https:", "http:"].includes(url.protocol) || !url.hostname || url.username || url.password)
    throw new Error("invalid-workspace-url");
  return url.origin;
}

export function connectedWorkspaceId(origin: string): string {
  const normalized = normalizeWorkspaceOrigin(origin);
  let first = 2166136261;
  let second = 3339675911;
  for (const character of normalized) {
    first = Math.imul(first ^ character.charCodeAt(0), 16777619);
    second = Math.imul(second ^ character.charCodeAt(0), 2246822519);
  }
  return `ws-${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0).toString(16).padStart(8, "0")}`;
}

export function validatedConnectedWorkspace(value: unknown): ConnectedWorkspace | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.origin !== "string" ||
    typeof row.displayName !== "string" ||
    !row.displayName.trim() ||
    !Array.isArray(row.apps)
  )
    return null;
  try {
    const origin = normalizeWorkspaceOrigin(row.origin);
    if (
      origin !== row.origin ||
      origin === LABS_ORIGIN ||
      row.workspaceId !== connectedWorkspaceId(origin)
    )
      return null;
    const workspace = value as ConnectedWorkspace;
    for (const app of workspace.apps) {
      if (
        !app ||
        typeof app !== "object" ||
        app.origin !== origin ||
        typeof app.appId !== "string" ||
        typeof app.displayName !== "string" ||
        typeof app.startPath !== "string" ||
        !Array.isArray(app.capabilities) ||
        (app.description !== undefined && typeof app.description !== "string")
      )
        return null;
    }
    const result = resolveWorkspaceApps([workspace], { origins: [origin] });
    if (
      result.rejected.length ||
      new Set(workspace.apps.map((app) => app.appId)).size !== workspace.apps.length
    )
      return null;
    return workspace;
  } catch {
    return null;
  }
}

export function setConnectedDesktopWorkspaces(workspaces: readonly ConnectedWorkspace[]): void {
  const validated = workspaces.map(validatedConnectedWorkspace);
  if (
    validated.some((workspace) => workspace === null) ||
    new Set(workspaces.map((workspace) => workspace.origin)).size !== workspaces.length ||
    new Set(workspaces.map((workspace) => workspace.workspaceId)).size !== workspaces.length
  )
    throw new Error("Invalid connected workspace snapshot");
  connectedWorkspaces = workspaces;
}

export function isConnectedWorkspaceOrigin(origin: string): boolean {
  return connectedWorkspaces.some((workspace) => workspace.origin === origin);
}

/** The catalog this process shows: the last list Dispatch gave it, else the fallback. */
export function desktopWorkspaces(): ReadonlyArray<WorkspaceDescriptor> {
  return [currentLabsWorkspace, ...connectedWorkspaces];
}

export function setDesktopCatalog(workspace: WorkspaceDescriptor | null): void {
  currentLabsWorkspace = workspace ?? DESKTOP_WORKSPACES[0]!;
}

export const DESKTOP_ORIGIN_ALLOWLIST: AppOriginAllowlist = {
  get origins() {
    return [
      ...PROOF_ORIGIN_ALLOWLIST.origins,
      LABS_ORIGIN,
      ...connectedWorkspaces.map((workspace) => workspace.origin),
    ];
  },
};
export function catalogAppNameForProfile(profileId: string): string | undefined {
  return resolveWorkspaceApps(
    [...desktopWorkspaces(), ...SYNTHETIC_WORKSPACES],
    DESKTOP_ORIGIN_ALLOWLIST,
  ).entries.find((entry) => entry.profileId === profileId)?.displayName;
}

const localAppOrigins = new Map<string, string>();

// Only the desktop host populates this map after validating a local manifest.
export function registerLocalAppOrigins(
  entries: readonly { profileId: string; url: string }[],
): void {
  localAppOrigins.clear();
  for (const entry of entries) {
    const url = new URL(entry.url);
    if (
      !/^anapp-local-[a-f0-9]{40}$/.test(entry.profileId) ||
      url.protocol !== "http:" ||
      !["127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username ||
      url.password
    )
      throw new Error("Invalid local app origin");
    localAppOrigins.set(entry.profileId, url.origin);
  }
}

/** `slides=http://127.0.0.1:3241` pairs point catalog apps at a local dev server. */
export const parseAppUrlOverrides = (raw: string): ReadonlyMap<string, string> =>
  new Map(
    raw.split(",").flatMap((pair) => {
      const entry = pair.trim();
      const separator = entry.indexOf("=");
      if (separator <= 0 || separator === entry.length - 1) return [];
      const app = entry.slice(0, separator);
      const parsed = new URL(entry.slice(separator + 1));
      return (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.username === "" &&
        parsed.password === "" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
        ? [[app, parsed.toString()] as const]
        : [];
    }),
  );

let appUrlOverrides: ReadonlyMap<string, string> = new Map();

// Only the desktop host sets this, once, before it opens an app session.
export function setAppUrlOverrides(overrides: ReadonlyMap<string, string>): void {
  appUrlOverrides = overrides;
}

export function currentAppUrlOverrides(): ReadonlyMap<string, string> {
  return appUrlOverrides;
}

function appUrlOverride(profileId: string): string | undefined {
  const decoded = decodeAppProfileId(profileId);
  return decoded && appUrlOverrides.get(workspaceRpcAppId(decoded));
}

export function appOriginForProfile(profileId: string): string {
  const local = localAppOrigins.get(profileId);
  if (local) return local;
  const override = appUrlOverride(profileId);
  if (override !== undefined) return new URL(override).origin;
  const decoded = decodeAppProfileId(profileId);
  if (decoded?.workspaceId === LABS_WORKSPACE_ID) return LABS_ORIGIN;
  if (decoded !== undefined) {
    const connected = connectedWorkspaces.find(
      (candidate) => candidate.workspaceId === decoded.workspaceId,
    );
    if (connected) return connected.origin;
  }
  const { entries, rejected } = resolveWorkspaceApps(
    [...SYNTHETIC_WORKSPACES, ...connectedWorkspaces],
    DESKTOP_ORIGIN_ALLOWLIST,
  );
  if (rejected.length) throw new Error("Invalid proof app manifest");
  const entry = entries.find((candidate) => candidate.profileId === profileId);
  if (!entry) throw new Error("Unknown proof app profile");
  return new URL(entry.url).origin;
}

export function appNavigationAllowed(url: string, origin: string): boolean {
  if (url === "about:blank") return true;
  try {
    const parsed = new URL(url);
    return parsed.origin === origin && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

// Navigation identities stay app-specific; only the hosted workspace shares storage.
export function appSessionProfileId(profileId: string): string {
  // A local server must never see the shared session.
  if (appUrlOverride(profileId) !== undefined) return profileId;
  const decoded = decodeAppProfileId(profileId);
  if (decoded?.workspaceId === LABS_WORKSPACE_ID)
    return encodeAppProfileId(LABS_WORKSPACE_ID, "labs-session");
  const workspace =
    decoded !== undefined
      ? connectedWorkspaces.find((candidate) => candidate.workspaceId === decoded.workspaceId)
      : undefined;
  return workspace ? encodeAppProfileId(workspace.workspaceId, "workspace-session") : profileId;
}

export function appSessionScope(scope: string): string {
  try {
    const identity: unknown = JSON.parse(scope);
    if (
      !Array.isArray(identity) ||
      identity.length !== 2 ||
      typeof identity[0] !== "string" ||
      typeof identity[1] !== "string"
    )
      return scope;
    const profile = appSessionProfileId(identity[1]);
    return profile === identity[1] ? scope : JSON.stringify([identity[0], profile]);
  } catch {
    return scope;
  }
}
