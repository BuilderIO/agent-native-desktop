import type { PreviewOpenInput } from "@t3tools/contracts";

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
}

export interface WorkspaceDescriptor {
  readonly workspaceId: string;
  readonly displayName: string;
  readonly apps: ReadonlyArray<AppDescriptor>;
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
// Slides used to run on its own beta host here. Steve 11-11: point Slides at Labs like the other nine apps, with the
// replica path /decks-2 - no new beta site, no DNS. The beta origin is therefore no longer allowed for a desktop app
// (appProfile.test.ts pins that), so the constant is gone rather than left as an unused escape hatch.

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

// This catalog is navigation metadata; authenticated workspace grants come from the broker.
export const DESKTOP_WORKSPACES: ReadonlyArray<WorkspaceDescriptor> = [
  {
    workspaceId: "beta",
    displayName: "Labs",
    apps: [
      ...(
        [
          ["mail", "Mail", "mail-2", "mail"],
          ["calendar", "Calendar", "calendar-2", "calendar"],
          ["content", "Content", "content-2", "file"],
          ["tasks", "Tasks", "tasks-2", "checklist"],
          ["crm", "CRM", "crm-2", "users"],
          ["analytics", "Analytics", "analytics-2", "chart-bar"],
          ["meeting-notes", "Meeting Notes", "meeting-notes-2", "notes"],
          ["voice", "Voice", "voice-2", "microphone"],
          ["clips", "Clips", "clips", "video"],
        ] satisfies ReadonlyArray<readonly [string, string, string, string]>
      ).map(([appId, displayName, host, icon]) => ({
        appId,
        displayName,
        icon,
        catalogId: host,
        origin: LABS_ORIGIN,
        startPath: `/${host}`,
        capabilities: ["preview"] as const,
        source: "workspace-app" as const,
      })),
      {
        appId: "slides",
        displayName: "Slides",
        icon: "presentation",
        catalogId: "slides",
        origin: LABS_ORIGIN,
        startPath: "/decks-2",
        capabilities: ["preview"],
        source: "workspace-app",
      },
    ],
  },
];
export const DESKTOP_ORIGIN_ALLOWLIST: AppOriginAllowlist = {
  origins: [
    ...PROOF_ORIGIN_ALLOWLIST.origins,
    ...DESKTOP_WORKSPACES.flatMap((workspace) => workspace.apps.map((app) => app.origin)),
  ],
};
const knownWorkspaces = [...DESKTOP_WORKSPACES, ...SYNTHETIC_WORKSPACES];

export function catalogAppNameForProfile(profileId: string): string | undefined {
  return resolveWorkspaceApps(knownWorkspaces, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (entry) => entry.profileId === profileId,
  )?.displayName;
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

export function appOriginForProfile(profileId: string): string {
  const local = localAppOrigins.get(profileId);
  if (local) return local;
  const { entries, rejected } = resolveWorkspaceApps(knownWorkspaces, DESKTOP_ORIGIN_ALLOWLIST);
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
  const entry = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (candidate) => candidate.profileId === profileId,
  );
  return entry && new URL(entry.url).origin === LABS_ORIGIN
    ? encodeAppProfileId(entry.workspaceId, "labs-session")
    : profileId;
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
