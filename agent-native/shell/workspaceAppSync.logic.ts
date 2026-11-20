import type { AppConnectResult } from "@t3tools/contracts";
import { LABS_ORIGIN, type ShellAppEntry } from "./appProfile";

export const CATALOG_REFRESH_MS = 10 * 60_000;
export const CONNECT_RETRY_MS = 30_000;

export interface WorkspaceAppSyncDeps {
  /** Dispatch's installed-app list read through the signed-in pane, or null. */
  readonly readCatalog: (entry: ShellAppEntry) => Promise<unknown>;
  /** Adopts a Dispatch answer locally; the rows to send the server, or null when it was unusable. */
  readonly applyCatalog: (value: unknown) => ReadonlyArray<unknown> | null;
  readonly pushCatalog: (rows: ReadonlyArray<unknown>) => Promise<void>;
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
  let catalogAt: number | undefined;
  const connected = new Set<string>();
  const attempts = new Map<string, number>();
  const running = new Set<string>();

  const syncCatalog = async (entry: ShellAppEntry) => {
    const now = deps.now();
    if (catalogAt !== undefined && now - catalogAt < CATALOG_REFRESH_MS) return;
    catalogAt = now;
    const rows = deps.applyCatalog(await deps.readCatalog(entry).catch(() => null));
    if (rows) await deps.pushCatalog(rows);
    else catalogAt = undefined;
  };

  const connect = async (entry: ShellAppEntry) => {
    const app = entry.appId;
    const last = attempts.get(app);
    if (connected.has(app) || running.has(app)) return;
    if (last !== undefined && deps.now() - last < CONNECT_RETRY_MS) return;
    running.add(app);
    attempts.set(app, deps.now());
    try {
      let result = await deps.connect(app);
      if (result.status === "needs_approval" && (await deps.approve(entry, result.approvalUrl)))
        result = await deps.connect(app);
      if (result.status === "connected") connected.add(app);
    } finally {
      running.delete(app);
    }
  };

  return (entry: ShellAppEntry): Promise<void> => {
    try {
      if (new URL(entry.url).origin !== LABS_ORIGIN) return Promise.resolve();
    } catch {
      return Promise.resolve();
    }
    return Promise.allSettled([syncCatalog(entry), connect(entry)]).then(() => undefined);
  };
}
