import {
  connectedWorkspaceId,
  LABS_ORIGIN,
  normalizeWorkspaceOrigin,
  parseDispatchCatalog,
  parseWorkspaceDispatchCatalog,
  setConnectedDesktopWorkspaces,
  validatedConnectedWorkspace,
  withoutBuilderOnlyLabsApps,
  type ConnectedWorkspace,
  type WorkspaceDescriptor,
} from "@agent-native/shell/appProfile";

export type MobileWorkspaceConnectionErrorCode =
  | "invalid-url"
  | "duplicate"
  | "built-in"
  | "unreachable"
  | "not-workspace";

// oxlint-disable-next-line effecttsgo/extends-native-error -- surfaced to UI catch blocks as a typed Error.
export class MobileWorkspaceConnectionError extends Error {
  readonly code: MobileWorkspaceConnectionErrorCode;
  constructor(code: MobileWorkspaceConnectionErrorCode) {
    super(code);
    this.code = code;
  }
}

export interface ConnectedWorkspacesStorage {
  load(): Promise<ReadonlyArray<ConnectedWorkspace> | null>;
  save(workspaces: ReadonlyArray<ConnectedWorkspace>): Promise<void>;
}

const CONNECTED_WORKSPACES_FILE = "workspace-connected-workspaces.json";
export const DISPATCH_CATALOG_PATH =
  "/dispatch/_agent-native/actions/list-workspace-apps?includeAgentCards=false&audience=all";
const AGENT_CARD_PATH = "/dispatch/.well-known/agent-card.json";
const DISCOVER_TIMEOUT_MS = 10_000;

function sanitizeWorkspaces(raw: unknown): ReadonlyArray<ConnectedWorkspace> {
  if (!Array.isArray(raw)) return [];
  const seenOrigins = new Set<string>();
  const result: ConnectedWorkspace[] = [];
  for (const item of raw) {
    const valid = validatedConnectedWorkspace(item);
    if (!valid || seenOrigins.has(valid.origin)) continue;
    seenOrigins.add(valid.origin);
    result.push(valid);
  }
  return result;
}

export const diskConnectedWorkspacesStorage: ConnectedWorkspacesStorage = {
  async load() {
    try {
      const { File, Paths } = await import("expo-file-system");
      const file = new File(Paths.document, CONNECTED_WORKSPACES_FILE);
      if (!file.exists) return null;
      const parsed: unknown = JSON.parse(await file.text());
      return sanitizeWorkspaces(parsed);
    } catch {
      return null;
    }
  },
  async save(workspaces) {
    try {
      const { File, Paths } = await import("expo-file-system");
      const file = new File(Paths.document, CONNECTED_WORKSPACES_FILE);
      if (!file.exists) file.create({ intermediates: true });
      file.write(JSON.stringify(workspaces));
    } catch {
      // Best-effort persistence; in-memory state remains authoritative for this session.
    }
  },
};

export function createConnectedWorkspacesStore(options: {
  readonly storage: ConnectedWorkspacesStorage;
  readonly syncShell?: boolean;
}) {
  let workspaces: ReadonlyArray<ConnectedWorkspace> = [];
  let labsWorkspace: WorkspaceDescriptor | null = null;
  let mutatedBeforeHydrate = false;
  let hydrated = false;
  let revision = 0;
  const listeners = new Set<() => void>();

  const emit = () => {
    revision += 1;
    if (options.syncShell !== false) {
      setConnectedDesktopWorkspaces(workspaces);
    }
    for (const listener of listeners) listener();
  };

  const commitWorkspaces = (next: ReadonlyArray<ConnectedWorkspace>, persist = true) => {
    workspaces = next;
    emit();
    if (persist) void options.storage.save(workspaces);
  };

  return {
    getRevision: (): number => revision,
    getConnectedWorkspaces: (): ReadonlyArray<ConnectedWorkspace> => workspaces,
    getLabsWorkspace: (): WorkspaceDescriptor | null => labsWorkspace,
    hasOrigin: (origin: string): boolean => workspaces.some((ws) => ws.origin === origin),
    connectWorkspace(workspace: ConnectedWorkspace) {
      if (workspace.origin === LABS_ORIGIN) {
        throw new MobileWorkspaceConnectionError("built-in");
      }
      if (workspaces.some((candidate) => candidate.origin === workspace.origin)) {
        throw new MobileWorkspaceConnectionError("duplicate");
      }
      const valid = validatedConnectedWorkspace(workspace);
      if (!valid) {
        throw new MobileWorkspaceConnectionError("not-workspace");
      }
      mutatedBeforeHydrate = true;
      commitWorkspaces([...workspaces, valid]);
    },
    applyWorkspaceCatalog(origin: string, payload: unknown): boolean {
      if (origin === LABS_ORIGIN) {
        const parsed = parseDispatchCatalog(payload, true);
        if (!parsed) {
          if (labsWorkspace) {
            const publicWorkspace = withoutBuilderOnlyLabsApps(labsWorkspace);
            if (publicWorkspace.apps.length !== labsWorkspace.apps.length) {
              labsWorkspace = publicWorkspace;
              emit();
            }
          }
          return false;
        }
        labsWorkspace = parsed;
        emit();
        return true;
      }
      const saved = workspaces.find((candidate) => candidate.origin === origin);
      if (!saved) return false;
      const catalog = parseWorkspaceDispatchCatalog(payload, saved);
      if (!catalog || catalog.apps.length === 0) return false;
      const dispatch = saved.apps.find((app) => app.appId === "dispatch");
      const nextApps = [
        ...catalog.apps.filter((app) => app.appId !== "dispatch"),
        ...(dispatch ? [dispatch] : []),
      ];
      const nextWorkspace = validatedConnectedWorkspace({
        ...saved,
        apps: nextApps,
      });
      if (!nextWorkspace) return false;
      if (JSON.stringify(saved.apps) === JSON.stringify(nextWorkspace.apps)) return true;
      mutatedBeforeHydrate = true;
      commitWorkspaces(
        workspaces.map((candidate) => (candidate.origin === origin ? nextWorkspace : candidate)),
      );
      return true;
    },
    removeWorkspace(origin: string): ConnectedWorkspace | null {
      const target = workspaces.find((candidate) => candidate.origin === origin) ?? null;
      if (!target) return null;
      mutatedBeforeHydrate = true;
      commitWorkspaces(workspaces.filter((candidate) => candidate.origin !== origin));
      return target;
    },
    async hydrate() {
      if (hydrated) return;
      hydrated = true;
      const saved = await options.storage.load();
      if (saved === null || mutatedBeforeHydrate) return;
      commitWorkspaces(sanitizeWorkspaces(saved), false);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const connectedWorkspacesStore = createConnectedWorkspacesStore({
  storage: diskConnectedWorkspacesStorage,
});

type FetchLike = (
  input: string,
  init?: { readonly headers?: Record<string, string>; readonly signal?: AbortSignal },
) => Promise<{ readonly ok: boolean; json(): Promise<unknown> }>;

/**
 * Probes a workspace origin's public A2A Agent Card to verify it is an Agent-Native workspace,
 * matching Desktop's `discoverWorkspace` contract.
 */
export async function discoverMobileWorkspace(
  input: string,
  options: {
    readonly existingOrigins?: ReadonlyArray<string>;
    readonly fetchImpl?: FetchLike;
  } = {},
): Promise<ConnectedWorkspace> {
  let origin: string;
  try {
    origin = normalizeWorkspaceOrigin(input);
  } catch {
    throw new MobileWorkspaceConnectionError("invalid-url");
  }
  if (origin === LABS_ORIGIN) {
    throw new MobileWorkspaceConnectionError("built-in");
  }
  const existing =
    options.existingOrigins ??
    connectedWorkspacesStore.getConnectedWorkspaces().map((ws) => ws.origin);
  if (existing.includes(origin)) {
    throw new MobileWorkspaceConnectionError("duplicate");
  }

  const doFetch: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DISCOVER_TIMEOUT_MS);

  let card: unknown;
  try {
    const response = await doFetch(`${origin}${AGENT_CARD_PATH}`, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${String(response.ok)}`);
    card = await response.json();
  } catch {
    clearTimeout(timeout);
    throw new MobileWorkspaceConnectionError("unreachable");
  }
  clearTimeout(timeout);

  if (typeof card !== "object" || card === null) {
    throw new MobileWorkspaceConnectionError("not-workspace");
  }
  const { name, url, capabilities } = card as Record<string, unknown>;
  const connect =
    typeof capabilities === "object" &&
    capabilities !== null &&
    "connect" in capabilities &&
    Boolean(capabilities.connect);
  if (typeof name !== "string" || !name.trim() || typeof url !== "string" || !connect) {
    throw new MobileWorkspaceConnectionError("not-workspace");
  }
  try {
    const endpoint = new URL(url);
    if (
      endpoint.origin !== origin ||
      endpoint.pathname !== "/dispatch/_agent-native/a2a" ||
      endpoint.username ||
      endpoint.password
    ) {
      throw new Error("invalid endpoint");
    }
  } catch {
    throw new MobileWorkspaceConnectionError("not-workspace");
  }

  const cardName = name.trim().slice(0, 60);
  const displayName =
    cardName.toLowerCase() === "dispatch" ? new URL(origin).host.slice(0, 60) : cardName;
  const workspaceId = connectedWorkspaceId(origin);
  const dispatchApp = {
    appId: "dispatch",
    displayName: cardName,
    origin,
    startPath: "/dispatch",
    catalogId: "dispatch",
    capabilities: ["preview"] as const,
    source: "workspace-app" as const,
    icon: "apps",
  };

  // Best-effort: if the workspace exposes its app catalog without extra auth, populate right away.
  let apps: ConnectedWorkspace["apps"] = [dispatchApp];
  try {
    const catalogResponse = await doFetch(`${origin}${DISPATCH_CATALOG_PATH}`, {
      headers: { Accept: "application/json" },
    });
    if (catalogResponse.ok) {
      const payload = await catalogResponse.json();
      const parsed = parseWorkspaceDispatchCatalog(payload, {
        origin,
        workspaceId,
        displayName,
      });
      if (parsed && parsed.apps.length > 0) {
        apps = [...parsed.apps.filter((app) => app.appId !== "dispatch"), dispatchApp];
      }
    }
  } catch {
    // Expected when the workspace requires sign-in; AppViewHost populates apps after sign-in.
  }

  return {
    origin,
    workspaceId,
    displayName,
    apps,
  };
}
