import * as NodeCrypto from "node:crypto";

export type WorkspaceKind = "hosted" | "local-private" | "templates";
export type AppDescriptor = Readonly<{ id: string; name: string; url: string; icon?: string }>;
export type WorkspaceDescriptor = Readonly<{
  authority: string;
  serverWorkspaceId: string;
  name: string;
  kind: WorkspaceKind;
  apps: readonly AppDescriptor[];
  isDefault?: boolean;
}>;
export type BrokerIdentity = Readonly<{
  authority: string;
  serverWorkspaceId: string;
  accountId: string;
  accountEpoch: string;
  revocation: string;
}>;
export type CallerContext = BrokerIdentity &
  Readonly<{ sessionId: string; runId: string; target: string }>;
export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; reason: "unavailable" | "revoked" | "invalid" };
export interface Broker {
  // Authenticated identity for this connection, obtained from the desktop broker.
  current(connectionKey: string): BrokerIdentity | null;
  subscribe(listener: () => void): () => void;
  // Validate session, run and target against trusted server-owned state.
  authorizeContext(context: CallerContext): boolean;
}
export interface Storage {
  load(): Promise<string | null>;
  save(value: string): Promise<void>;
}

type Stored = {
  version: 1;
  workspaces: WorkspaceDescriptor[];
  selections: Record<string, Record<string, string>>;
  showDefault: boolean;
};
const nonempty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

export function normalizeAuthority(input: string): string {
  const url = new URL(input);
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid authority origin");
  return url.origin;
}
export function connectionKey(authority: string, serverWorkspaceId: string): string {
  if (!nonempty(serverWorkspaceId)) throw new Error("Missing stable workspace id");
  return JSON.stringify([normalizeAuthority(authority), serverWorkspaceId]);
}
export function workspacePartition(key: string): string {
  return `anapp-${NodeCrypto.createHash("sha256").update(key).digest("hex").slice(0, 48)}`;
}
function appUrl(input: string): string {
  const url = new URL(input);
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new Error("Invalid app URL");
  return url.toString();
}
function descriptor(value: WorkspaceDescriptor): WorkspaceDescriptor {
  const authority = normalizeAuthority(value.authority);
  connectionKey(authority, value.serverWorkspaceId);
  if (
    !nonempty(value.name) ||
    !["hosted", "local-private", "templates"].includes(value.kind) ||
    !Array.isArray(value.apps)
  )
    throw new Error("Invalid workspace");
  const ids = new Set<string>();
  const apps = value.apps.map((app) => {
    if (!nonempty(app.id) || !nonempty(app.name) || ids.has(app.id)) throw new Error("Invalid app");
    ids.add(app.id);
    return {
      id: app.id,
      name: app.name,
      url: appUrl(app.url),
      ...(app.icon === undefined ? {} : { icon: app.icon }),
    };
  });
  if (
    value.kind === "local-private" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(authority).hostname)
  )
    throw new Error("Local workspace requires loopback authority");
  return {
    authority,
    serverWorkspaceId: value.serverWorkspaceId,
    name: value.name,
    kind: value.kind,
    apps,
    ...(value.isDefault ? { isDefault: true } : {}),
  };
}
function sameIdentity(a: BrokerIdentity | null, b: BrokerIdentity): boolean {
  if (!a) return false;
  try {
    return (
      connectionKey(a.authority, a.serverWorkspaceId) ===
        connectionKey(b.authority, b.serverWorkspaceId) &&
      a.accountId === b.accountId &&
      a.accountEpoch === b.accountEpoch &&
      a.revocation === b.revocation &&
      [a.accountId, a.accountEpoch, a.revocation].every(nonempty)
    );
  } catch {
    return false;
  }
}
function validIdentity(identity: BrokerIdentity | null, key: string): identity is BrokerIdentity {
  if (
    !identity ||
    ![identity.accountId, identity.accountEpoch, identity.revocation].every(nonempty)
  )
    return false;
  try {
    return connectionKey(identity.authority, identity.serverWorkspaceId) === key;
  } catch {
    return false;
  }
}

export class WorkspaceRegistry {
  private state: Stored = { version: 1, workspaces: [], selections: {}, showDefault: true };
  private storage: Storage;
  private broker: Broker;
  private pending: Promise<void> = Promise.resolve();
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private constructor(storage: Storage, broker: Broker) {
    this.storage = storage;
    this.broker = broker;
  }
  static async open(storage: Storage, broker: Broker): Promise<WorkspaceRegistry> {
    const registry = new WorkspaceRegistry(storage, broker);
    const raw = await storage.load();
    if (raw !== null) {
      const data: unknown = JSON.parse(raw);
      if (!data || typeof data !== "object") throw new Error("Invalid registry");
      const stored = data as Stored;
      if (
        stored.version !== 1 ||
        !Array.isArray(stored.workspaces) ||
        typeof stored.showDefault !== "boolean" ||
        !stored.selections ||
        typeof stored.selections !== "object" ||
        Array.isArray(stored.selections)
      )
        throw new Error("Invalid registry");
      const workspaces = stored.workspaces.map(descriptor);
      if (
        new Set(workspaces.map((w) => connectionKey(w.authority, w.serverWorkspaceId))).size !==
        workspaces.length
      )
        throw new Error("Duplicate workspace");
      const selections: Stored["selections"] = Object.create(null);
      for (const [key, accounts] of Object.entries(stored.selections)) {
        if (!accounts || typeof accounts !== "object" || Array.isArray(accounts))
          throw new Error("Invalid selections");
        selections[key] = Object.create(null);
        for (const [account, app] of Object.entries(accounts)) {
          if (!nonempty(account) || !nonempty(app)) throw new Error("Invalid selection");
          selections[key][account] = app;
        }
      }
      registry.state = { version: 1, workspaces, selections, showDefault: stored.showDefault };
    }
    return registry;
  }
  private async commit(next: Stored): Promise<void> {
    await this.storage.save(JSON.stringify(next));
    this.state = next;
  }
  list(): readonly WorkspaceDescriptor[] {
    return structuredClone(
      this.state.workspaces.filter((w) => this.state.showDefault || !w.isDefault),
    );
  }
  put(workspace: WorkspaceDescriptor, identity: BrokerIdentity): Promise<Result<string>> {
    return this.enqueue(() => this.putUnlocked(workspace, identity));
  }
  private async putUnlocked(
    workspace: WorkspaceDescriptor,
    identity: BrokerIdentity,
  ): Promise<Result<string>> {
    let item: WorkspaceDescriptor, key: string;
    try {
      item = descriptor(workspace);
      key = connectionKey(item.authority, item.serverWorkspaceId);
    } catch {
      return { ok: false, reason: "invalid" };
    }
    if (!validIdentity(identity, key) || !sameIdentity(this.broker.current(key), identity))
      return { ok: false, reason: "unavailable" };
    await this.commit({
      ...this.state,
      workspaces: [
        ...this.state.workspaces.filter(
          (w) => connectionKey(w.authority, w.serverWorkspaceId) !== key,
        ),
        item,
      ],
    });
    if (!sameIdentity(this.broker.current(key), identity)) return { ok: false, reason: "revoked" };
    return { ok: true, value: key };
  }
  setDefaultVisible(visible: boolean): Promise<void> {
    return this.enqueue(() => this.commit({ ...this.state, showDefault: visible }));
  }
  select(key: string, identity: BrokerIdentity, appId: string): Promise<Result<void>> {
    return this.enqueue(() => this.selectUnlocked(key, identity, appId));
  }
  private async selectUnlocked(
    key: string,
    identity: BrokerIdentity,
    appId: string,
  ): Promise<Result<void>> {
    const workspace = this.state.workspaces.find(
      (w) => connectionKey(w.authority, w.serverWorkspaceId) === key,
    );
    if (!workspace || !workspace.apps.some((a) => a.id === appId))
      return { ok: false, reason: "invalid" };
    if (!validIdentity(identity, key) || !sameIdentity(this.broker.current(key), identity))
      return { ok: false, reason: "unavailable" };
    const selections = {
      ...this.state.selections,
      [key]: { ...this.state.selections[key], [identity.accountId]: appId },
    };
    await this.commit({ ...this.state, selections });
    if (!sameIdentity(this.broker.current(key), identity)) return { ok: false, reason: "revoked" };
    return { ok: true, value: undefined };
  }
  selected(key: string, identity: BrokerIdentity): Result<AppDescriptor | null> {
    if (!validIdentity(identity, key) || !sameIdentity(this.broker.current(key), identity))
      return { ok: false, reason: "unavailable" };
    const workspace = this.state.workspaces.find(
      (w) => connectionKey(w.authority, w.serverWorkspaceId) === key,
    );
    if (!workspace) return { ok: false, reason: "invalid" };
    const id = this.state.selections[key]?.[identity.accountId];
    return { ok: true, value: structuredClone(workspace.apps.find((a) => a.id === id) ?? null) };
  }
  remove(key: string, identity: BrokerIdentity): Promise<Result<void>> {
    return this.enqueue(() => this.removeUnlocked(key, identity));
  }
  private async removeUnlocked(key: string, identity: BrokerIdentity): Promise<Result<void>> {
    if (!validIdentity(identity, key) || !sameIdentity(this.broker.current(key), identity))
      return { ok: false, reason: "unavailable" };
    const selections = { ...this.state.selections };
    delete selections[key];
    await this.commit({
      ...this.state,
      selections,
      workspaces: this.state.workspaces.filter(
        (w) => connectionKey(w.authority, w.serverWorkspaceId) !== key,
      ),
    });
    if (!sameIdentity(this.broker.current(key), identity)) return { ok: false, reason: "revoked" };
    return { ok: true, value: undefined };
  }
}

export async function withAuthorizedContext<T>(
  broker: Broker,
  context: CallerContext | null,
  work: (context: CallerContext, signal: AbortSignal) => Promise<T>,
): Promise<Result<T>> {
  if (!context || ![context.sessionId, context.runId, context.target].every(nonempty))
    return { ok: false, reason: "unavailable" };
  let key: string;
  try {
    key = connectionKey(context.authority, context.serverWorkspaceId);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (
    !validIdentity(context, key) ||
    !sameIdentity(broker.current(key), context) ||
    !broker.authorizeContext(context)
  )
    return { ok: false, reason: "unavailable" };
  const snapshot = Object.freeze({ ...context });
  const controller = new AbortController();
  const unsubscribe = broker.subscribe(() => {
    if (!sameIdentity(broker.current(key), snapshot) || !broker.authorizeContext(snapshot))
      controller.abort();
  });
  try {
    if (!sameIdentity(broker.current(key), snapshot) || !broker.authorizeContext(snapshot))
      return { ok: false, reason: "revoked" };
    try {
      const value = await work(snapshot, controller.signal);
      return controller.signal.aborted ||
        !sameIdentity(broker.current(key), snapshot) ||
        !broker.authorizeContext(snapshot)
        ? { ok: false, reason: "revoked" }
        : { ok: true, value };
    } catch (error) {
      if (
        controller.signal.aborted ||
        !sameIdentity(broker.current(key), snapshot) ||
        !broker.authorizeContext(snapshot)
      )
        return { ok: false, reason: "revoked" };
      throw error;
    }
  } finally {
    unsubscribe();
  }
}
