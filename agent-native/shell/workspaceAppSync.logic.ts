import type { AppConnectResult } from "@t3tools/contracts";
import { LABS_ORIGIN, isConnectedWorkspaceOrigin, type ShellAppEntry } from "./appProfile";

export const CATALOG_REFRESH_MS = 10 * 60_000;
export const CONNECT_RETRY_MS = 30_000;

export interface WorkspaceAppSyncDeps {
  /** Dispatch's installed-app list read through the signed-in pane, or null. */
  readonly readCatalog: (entry: ShellAppEntry) => Promise<unknown>;
  /** Adopts a Dispatch answer locally; the rows to send the server, or null when it was unusable. */
  readonly applyCatalog: (value: unknown, entry: ShellAppEntry) => ReadonlyArray<unknown> | null;
  readonly pushCatalog: (rows: ReadonlyArray<unknown>, entry: ShellAppEntry) => Promise<void>;
  readonly connect: (app: string) => Promise<AppConnectResult>;
  /** Approves the app's device page with the person's signed-in session in the pane. */
  readonly approve: (entry: ShellAppEntry, approvalUrl: string) => Promise<boolean>;
  /** Opaque non-PII account key from the pane, null when explicitly signed out, or undefined when unreachable. */
  readonly readAccount?: (entry: ShellAppEntry) => Promise<string | null | undefined>;
  /** Called before re-authorizing when a workspace's observed account is recorded, switches, or signs out. */
  readonly onAccountChange?: (origin: string, account: string | null) => Promise<void> | void;
  readonly now: () => number;
}

/**
 * Runs when a Labs app page loads in a pane: refreshes the app list from Dispatch and connects the
 * app for the agent. The person signing in to the app in the pane is the consent, as for Dispatch,
 * so no second approval click is asked. A failed attempt retries on a later load.
 */
export function createWorkspaceAppSync(deps: WorkspaceAppSyncDeps) {
  const workspaces = new Map<string, ReturnType<typeof createSync>>();
  const knownAccounts = new Map<string, string | null>();
  const generations = new Map<string, number>();
  let disposed = false;
  const resetRunner = (origin: string) => {
    generations.set(origin, (generations.get(origin) ?? 0) + 1);
    workspaces.get(origin)?.stop();
    workspaces.delete(origin);
  };
  const sync = async (entry: ShellAppEntry): Promise<void> => {
    if (disposed) return;
    let origin: string;
    try {
      origin = new URL(entry.url).origin;
    } catch {
      return;
    }
    if (origin !== LABS_ORIGIN && !isConnectedWorkspaceOrigin(origin)) return;
    const generation = generations.get(origin) ?? 0;
    if (deps.readAccount) {
      const observed = await deps.readAccount(entry).catch(() => undefined);
      if (disposed || (generations.get(origin) ?? 0) !== generation) return;
      if (observed !== undefined) {
        const previous = knownAccounts.get(origin);
        const switched =
          observed === null
            ? previous !== null
            : previous !== undefined && previous !== null && previous !== observed;
        const newlyKnown = previous !== observed;
        if (switched) {
          knownAccounts.set(origin, observed);
          resetRunner(origin);
          await deps.onAccountChange?.(origin, observed);
          if (disposed || observed === null) return;
        } else if (newlyKnown) {
          knownAccounts.set(origin, observed);
          await deps.onAccountChange?.(origin, observed);
          if (disposed || observed === null) return;
        } else if (observed === null) {
          return;
        }
      }
    }
    let workspace = workspaces.get(origin);
    if (!workspace) {
      workspace = createSync(deps, origin);
      workspaces.set(origin, workspace);
    }
    return workspace.run(entry);
  };
  return Object.assign(sync, {
    forgetWorkspace(origin: string, clearAccount = false) {
      resetRunner(origin);
      if (clearAccount) knownAccounts.delete(origin);
    },
    dispose() {
      disposed = true;
      for (const workspace of workspaces.values()) workspace.stop();
      workspaces.clear();
      knownAccounts.clear();
      generations.clear();
    },
  });
}

// A reconnect, even at the same address, must not inherit pending work from the old session.
function createSync(deps: WorkspaceAppSyncDeps, origin: string) {
  let stopped = false;
  let catalogAt: number | undefined;
  let reading = false;
  const connected = new Set<string>();
  const attempts = new Map<string, number>();
  const running = new Set<string>();

  const authorize = async (app: string, entry: ShellAppEntry) => {
    const result = await deps.connect(app);
    if (stopped || result.status !== "needs_approval") return result;
    const approved = await deps.approve(entry, result.approvalUrl);
    return approved && !stopped ? deps.connect(app) : result;
  };
  const syncCatalog = async (entry: ShellAppEntry) => {
    const now = deps.now();
    if (reading) return;
    if (origin !== LABS_ORIGIN && catalogAt !== undefined && now - catalogAt < CATALOG_REFRESH_MS)
      return;
    catalogAt = now;
    reading = true;
    try {
      const result =
        origin === LABS_ORIGIN
          ? undefined
          : await authorize(`${entry.workspaceId}:dispatch`, entry);
      if (stopped) return;
      const value =
        result?.status === "connected" && result.catalog?.length
          ? result.catalog
          : await deps.readCatalog(entry).catch(() => null);
      if (stopped) return;
      const rows = deps.applyCatalog(value, entry);
      if (rows) await deps.pushCatalog(rows, entry);
      else catalogAt = undefined;
    } finally {
      reading = false;
    }
  };

  const connect = async (entry: ShellAppEntry) => {
    if (entry.appId === "dispatch") return;
    const app = origin === LABS_ORIGIN ? entry.appId : `${entry.workspaceId}:${entry.appId}`;
    const last = attempts.get(app);
    if (connected.has(app) || running.has(app)) return;
    if (last !== undefined && deps.now() - last < CONNECT_RETRY_MS) return;
    running.add(app);
    attempts.set(app, deps.now());
    try {
      const result = await authorize(app, entry);
      if (result.status === "connected") connected.add(app);
    } finally {
      running.delete(app);
    }
  };

  return {
    run: (entry: ShellAppEntry) =>
      Promise.allSettled([syncCatalog(entry), connect(entry)]).then(() => undefined),
    stop() {
      stopped = true;
    },
  };
}
