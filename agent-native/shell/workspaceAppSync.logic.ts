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
  readonly now: () => number;
}

/**
 * Runs when a Labs app page loads in a pane: refreshes the app list from Dispatch and connects the
 * app for the agent. The person signing in to the app in the pane is the consent, as for Dispatch,
 * so no second approval click is asked. A failed attempt retries on a later load.
 */
export function createWorkspaceAppSync(deps: WorkspaceAppSyncDeps) {
  const catalogAt = new Map<string, number>();
  const connected = new Set<string>();
  const attempts = new Map<string, number>();
  const running = new Set<string>();
  const catalogReads = new Set<string>();

  const authorize = async (app: string, entry: ShellAppEntry) => {
    let result = await deps.connect(app);
    if (result.status === "needs_approval" && (await deps.approve(entry, result.approvalUrl)))
      result = await deps.connect(app);
    return result;
  };
  const syncCatalog = async (entry: ShellAppEntry) => {
    const origin = new URL(entry.url).origin;
    const now = deps.now();
    if (catalogReads.has(origin)) return;
    const previous = catalogAt.get(origin);
    if (origin !== LABS_ORIGIN && previous !== undefined && now - previous < CATALOG_REFRESH_MS)
      return;
    catalogAt.set(origin, now);
    catalogReads.add(origin);
    try {
      const value =
        origin === LABS_ORIGIN
          ? await deps.readCatalog(entry).catch(() => null)
          : await authorize(`${entry.workspaceId}:dispatch`, entry).then((result) =>
              result.status === "connected" && result.catalog?.length
                ? result.catalog
                : deps.readCatalog(entry).catch(() => null),
            );
      const rows = deps.applyCatalog(value, entry);
      if (rows) await deps.pushCatalog(rows, entry);
      else catalogAt.delete(origin);
    } finally {
      catalogReads.delete(origin);
    }
  };

  const connect = async (entry: ShellAppEntry) => {
    if (entry.appId === "dispatch") return;
    const app =
      new URL(entry.url).origin === LABS_ORIGIN
        ? entry.appId
        : `${entry.workspaceId}:${entry.appId}`;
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

  const sync = (entry: ShellAppEntry): Promise<void> => {
    try {
      const origin = new URL(entry.url).origin;
      if (origin !== LABS_ORIGIN && !isConnectedWorkspaceOrigin(origin)) return Promise.resolve();
    } catch {
      return Promise.resolve();
    }
    return Promise.allSettled([syncCatalog(entry), connect(entry)]).then(() => undefined);
  };
  return Object.assign(sync, {
    forgetWorkspace(origin: string, workspaceId: string) {
      catalogAt.delete(origin);
      const prefix = `${workspaceId}:`;
      for (const app of connected) if (app.startsWith(prefix)) connected.delete(app);
      for (const app of attempts.keys()) if (app.startsWith(prefix)) attempts.delete(app);
    },
  });
}
