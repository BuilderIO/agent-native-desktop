import * as NodeCrypto from "node:crypto";

export type Failure = "unavailable" | "unsupported" | "unreadable" | "unauthenticated" | "revoked";
export type Result<T> = { status: "ok"; value: T } | { status: Failure };
export type Connection = Readonly<{
  authority: string;
  workspaceId: string;
  kind: "hosted" | "local-private";
}>;
export type Identity = Readonly<{
  authority: string;
  workspaceId: string;
  principalId: string;
  epoch: string;
  revocation: string;
}>;
export type App = Readonly<{
  id: string;
  path: string;
  url: string;
  name?: string;
  icon?: string;
  profileId?: string;
}>;
export type Metadata = Readonly<{ connection: Connection; label: string }>;
export type Snapshot = Readonly<{
  status: Failure | "loading" | "ok";
  apps: readonly App[];
  selected: string | null;
}>;

export function connectionKey(c: Pick<Connection, "authority" | "workspaceId">): string {
  const url = new URL(c.authority);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !c.workspaceId.trim()
  )
    throw new Error("Invalid connection");
  return JSON.stringify([url.origin, c.workspaceId]);
}
function validateConnection(c: Connection): void {
  connectionKey(c);
  const url = new URL(c.authority);
  if (c.kind === "hosted" && url.protocol !== "https:")
    throw new Error("Hosted authority requires HTTPS");
  if (c.kind === "local-private" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    throw new Error("Local authority must be loopback");
}
export function partitionForConnection(c: Connection): string {
  return `anapp-${NodeCrypto.createHash("sha256").update(connectionKey(c)).digest("hex").slice(0, 48)}`;
}
function validIdentity(c: Connection, identity: Identity): boolean {
  try {
    return (
      connectionKey(c) === connectionKey(identity) &&
      !!identity.principalId.trim() &&
      !!identity.epoch.trim() &&
      !!identity.revocation.trim()
    );
  } catch {
    return false;
  }
}
function readIdentity(source: IdentitySource, c: Connection): Result<Identity> {
  try {
    return source.current(c);
  } catch {
    return { status: "unavailable" };
  }
}
function same(a: Identity, b: Identity): boolean {
  return (
    validIdentity({ ...a, kind: "hosted" }, b) &&
    a.principalId === b.principalId &&
    a.epoch === b.epoch &&
    a.revocation === b.revocation
  );
}
// These adapters are host-owned. They must never derive identity from renderer input or catalog data.
export interface IdentitySource {
  current(connection: Connection): Result<Identity>;
  subscribe(listener: () => void): () => void;
}
export interface ManifestSource {
  read(connection: Connection, identity: Identity, signal: AbortSignal): Promise<Result<unknown>>;
}
export interface AtomicStorage {
  load(): Promise<string | null>;
  // Atomically replace the complete value, or reject without changing it.
  replace(value: string): Promise<void>;
}
export interface TrustedRunSource<Invocation> {
  resolve(invocation: Invocation): Result<
    Readonly<{
      connection: Connection;
      identity: Identity;
      sessionId: string;
      runId: string;
      target: string;
    }>
  >;
  isCurrent(invocation: Invocation): boolean;
  subscribe(listener: () => void): () => void;
}
type Stored = {
  version: 1;
  metadata: Metadata[];
  selections: Record<string, Record<string, string>>;
};
function manifest(raw: unknown, connection: Connection): readonly App[] {
  if (!raw || typeof raw !== "object" || !("apps" in raw) || !Array.isArray(raw.apps))
    throw new Error("Invalid manifest");
  const ids = new Set<string>();
  return raw.apps.map((item: unknown) => {
    if (
      !item ||
      typeof item !== "object" ||
      !("id" in item) ||
      !("path" in item) ||
      !("url" in item) ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      typeof item.path !== "string" ||
      !item.path.startsWith("/") ||
      item.path.startsWith("//") ||
      typeof item.url !== "string"
    )
      throw new Error("Invalid manifest app");
    if (
      /[\\%?#]/.test(item.path) ||
      item.path.split("/").some((segment) => segment === "." || segment === "..")
    )
      throw new Error("Invalid manifest path");
    const url = new URL(item.url);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      ids.has(item.id)
    )
      throw new Error("Invalid manifest app");
    ids.add(item.id);
    return {
      id: item.id,
      path: item.path,
      url: url.href,
      ...(connection.kind === "local-private"
        ? {
            profileId:
              "anapp-local-" +
              NodeCrypto.createHash("sha256")
                .update(JSON.stringify([connectionKey(connection), item.id]))
                .digest("hex")
                .slice(0, 40),
          }
        : {}),
      ...("name" in item && typeof item.name === "string" ? { name: item.name } : {}),
      ...("icon" in item && typeof item.icon === "string" && /^[a-z-]{1,40}$/.test(item.icon)
        ? { icon: item.icon }
        : {}),
    };
  });
}
export class WorkspaceService {
  private closed = false;
  private state: Stored = { version: 1, metadata: [], selections: {} };
  private snapshots = new Map<string, Snapshot>();
  private readyApps = new Map<string, { identity: Identity; apps: readonly App[] }>();
  private generations = new Map<string, number>();
  private controllers = new Map<string, AbortController>();
  private listeners = new Set<() => void>();
  private queue: Promise<void> = Promise.resolve();
  private unsubscribe: () => void;
  private storage: AtomicStorage;
  private identities: IdentitySource;
  private manifests: ManifestSource;
  private constructor(
    storage: AtomicStorage,
    identities: IdentitySource,
    manifests: ManifestSource,
  ) {
    this.storage = storage;
    this.identities = identities;
    this.manifests = manifests;
    this.unsubscribe = identities.subscribe(() => {
      for (const m of this.state.metadata) void this.refresh(m.connection);
    });
  }
  static async open(
    storage: AtomicStorage,
    identities: IdentitySource,
    manifests: ManifestSource,
  ): Promise<WorkspaceService> {
    const service = new WorkspaceService(storage, identities, manifests);
    try {
      const raw = await storage.load();
      if (raw !== null) {
        const data: unknown = JSON.parse(raw);
        if (
          !data ||
          typeof data !== "object" ||
          !("version" in data) ||
          data.version !== 1 ||
          !("metadata" in data) ||
          !Array.isArray(data.metadata) ||
          !("selections" in data) ||
          !data.selections ||
          typeof data.selections !== "object" ||
          Array.isArray(data.selections)
        )
          throw new Error("Invalid workspace storage");
        const metadata: Metadata[] = [];
        for (const item of data.metadata) {
          if (
            !item ||
            typeof item !== "object" ||
            typeof item.label !== "string" ||
            !item.connection ||
            typeof item.connection.authority !== "string" ||
            typeof item.connection.workspaceId !== "string" ||
            !["hosted", "local-private"].includes(item.connection.kind)
          )
            throw new Error("Invalid workspace metadata");
          const c: Connection = {
            authority: item.connection.authority,
            workspaceId: item.connection.workspaceId,
            kind: item.connection.kind,
          };
          validateConnection(c);
          metadata.push({ connection: c, label: item.label });
        }
        if (new Set(metadata.map((m) => connectionKey(m.connection))).size !== metadata.length)
          throw new Error("Duplicate connection");
        const selections: Stored["selections"] = Object.create(null);
        for (const [key, value] of Object.entries(data.selections)) {
          if (!value || typeof value !== "object" || Array.isArray(value))
            throw new Error("Invalid selection");
          const scoped: Record<string, string> = Object.create(null);
          selections[key] = scoped;
          for (const [principal, app] of Object.entries(value)) {
            if (!principal || typeof app !== "string" || !app) throw new Error("Invalid selection");
            scoped[principal] = app;
          }
        }
        service.state = { version: 1, metadata, selections };
      }
      for (const m of service.state.metadata) void service.refresh(m.connection);
      return service;
    } catch (error) {
      service.dispose();
      throw error;
    }
  }
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyApps.clear();
    this.unsubscribe();
    for (const controller of this.controllers.values()) controller.abort();
    this.listeners.clear();
  }
  subscribe(listener: () => void): () => void {
    if (this.closed) return () => {};
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(): void {
    for (const listener of this.listeners) listener();
  }
  list(): readonly Metadata[] {
    return structuredClone(this.state.metadata);
  }
  snapshot(c: Connection): Snapshot {
    const registered = this.state.metadata.find(
      (m) => connectionKey(m.connection) === connectionKey(c),
    );
    return structuredClone(
      (!this.closed && registered?.connection.kind === c.kind
        ? this.snapshots.get(connectionKey(c))
        : undefined) ?? { status: "unavailable", apps: [], selected: null },
    );
  }
  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
  putMetadata(metadata: Metadata): Promise<void> {
    return this.serialize(async () => {
      if (this.closed) throw new Error("Workspace service closed");
      validateConnection(metadata.connection);
      const key = connectionKey(metadata.connection);
      const c = {
        ...metadata.connection,
        authority: new URL(metadata.connection.authority).origin,
      };
      const existing = this.state.metadata.find((m) => connectionKey(m.connection) === key);
      if (existing && existing.connection.kind !== c.kind)
        throw new Error("Connection kind cannot change");
      if (!metadata.label.trim() || !["hosted", "local-private"].includes(c.kind))
        throw new Error("Invalid metadata");
      const next = {
        ...this.state,
        metadata: [
          ...this.state.metadata.filter((m) => connectionKey(m.connection) !== key),
          { connection: c, label: metadata.label },
        ],
      };
      await this.storage.replace(JSON.stringify(next));
      if (this.closed) return;
      this.state = next;
      void this.refresh(c);
    });
  }
  remove(c: Connection): Promise<void> {
    return this.serialize(async () => {
      const key = connectionKey(c);
      const next = {
        ...this.state,
        metadata: this.state.metadata.filter((m) => connectionKey(m.connection) !== key),
      };
      await this.storage.replace(JSON.stringify(next));
      this.state = next;
      this.controllers.get(key)?.abort();
      this.snapshots.delete(key);
      this.readyApps.delete(key);
      this.emit();
    });
  }
  async refresh(c: Connection): Promise<void> {
    if (this.closed) return;
    const key = connectionKey(c);
    const registered = this.state.metadata.find((m) => connectionKey(m.connection) === key);
    if (!registered || registered.connection.kind !== c.kind) return;
    c = registered.connection;
    const generation = (this.generations.get(key) ?? 0) + 1;
    this.generations.set(key, generation);
    this.controllers.get(key)?.abort();
    const controller = new AbortController();
    this.controllers.set(key, controller);
    const current = readIdentity(this.identities, c);
    if (current.status !== "ok" || !validIdentity(c, current.value)) {
      this.readyApps.delete(key);
      this.snapshots.set(key, {
        status: current.status === "ok" ? "unauthenticated" : current.status,
        apps: [],
        selected: null,
      });
      this.emit();
      return;
    }
    const identity = current.value;
    const ready = this.readyApps.get(key);
    const sameIdentity = ready !== undefined && same(ready.identity, identity);
    const apps = sameIdentity ? ready.apps : [];
    if (!sameIdentity) this.readyApps.delete(key);
    const chosen =
      this.state.selections[key]?.[JSON.stringify([identity.principalId, identity.epoch])] ?? null;
    this.snapshots.set(key, {
      status: "loading",
      apps,
      selected: apps.some((app) => app.id === chosen) ? chosen : null,
    });
    this.emit();
    let result: Result<unknown>;
    try {
      result = await this.manifests.read(c, identity, controller.signal);
    } catch {
      result = { status: "unavailable" };
    }
    if (this.closed || controller.signal.aborted || this.generations.get(key) !== generation)
      return;
    const now = readIdentity(this.identities, c);
    if (now.status !== "ok" || !same(identity, now.value)) {
      this.readyApps.delete(key);
      this.snapshots.set(key, {
        status: now.status === "ok" ? "revoked" : now.status,
        apps: [],
        selected: null,
      });
      this.emit();
      return;
    }
    if (result.status !== "ok") {
      this.readyApps.delete(key);
      this.snapshots.set(key, { status: result.status, apps: [], selected: null });
      this.emit();
      return;
    }
    try {
      const apps = manifest(result.value, c);
      this.readyApps.set(key, { identity: structuredClone(identity), apps });
      const chosen =
        this.state.selections[key]?.[JSON.stringify([identity.principalId, identity.epoch])] ??
        null;
      this.snapshots.set(key, {
        status: "ok",
        apps,
        selected: apps.some((a) => a.id === chosen) ? chosen : null,
      });
    } catch {
      this.readyApps.delete(key);
      this.snapshots.set(key, { status: "unreadable", apps: [], selected: null });
    }
    this.emit();
  }
  select(c: Connection, appId: string | null): Promise<Result<undefined>> {
    return this.serialize(async () => {
      if (this.closed) return { status: "unavailable" };
      const key = connectionKey(c);
      const registered = this.state.metadata.find((m) => connectionKey(m.connection) === key);
      if (!registered || registered.connection.kind !== c.kind) return { status: "unavailable" };
      c = registered.connection;
      const identity = readIdentity(this.identities, c);
      const snapshot = this.snapshot(c);
      const generation = this.generations.get(key);
      if (identity.status !== "ok") return identity;
      if (!validIdentity(c, identity.value)) return { status: "unauthenticated" };
      if (
        snapshot.status !== "ok" ||
        (appId !== null && !snapshot.apps.some((a) => a.id === appId))
      )
        return { status: "unavailable" };
      const selections = structuredClone(this.state.selections);
      const scoped: Record<string, string> = selections[key] ?? Object.create(null);
      selections[key] = scoped;
      const principalEpoch = JSON.stringify([identity.value.principalId, identity.value.epoch]);
      if (appId === null) delete scoped[principalEpoch];
      else scoped[principalEpoch] = appId;
      await this.storage.replace(JSON.stringify({ ...this.state, selections }));
      if (this.closed) return { status: "unavailable" };
      this.state = { ...this.state, selections };
      const now = readIdentity(this.identities, c);
      if (now.status !== "ok" || !same(identity.value, now.value)) {
        void this.refresh(c);
        return { status: "revoked" };
      }
      if (this.generations.get(key) !== generation) return { status: "unavailable" };
      this.snapshots.set(key, { ...snapshot, selected: appId });
      this.emit();
      return { status: "ok", value: undefined };
    });
  }
}
export async function withTrustedRun<I, T>(
  source: TrustedRunSource<I>,
  identities: IdentitySource,
  invocation: I,
  work: (
    context: Extract<ReturnType<TrustedRunSource<I>["resolve"]>, { status: "ok" }>["value"],
    signal: AbortSignal,
  ) => Promise<T>,
): Promise<Result<T>> {
  const resolved = source.resolve(invocation);
  if (resolved.status !== "ok") return resolved;
  const context = resolved.value;
  const valid = () => {
    const current = readIdentity(identities, context.connection);
    return (
      !!context.sessionId &&
      !!context.runId &&
      !!context.target &&
      current.status === "ok" &&
      validIdentity(context.connection, context.identity) &&
      same(context.identity, current.value) &&
      source.isCurrent(invocation)
    );
  };
  if (!valid()) return { status: "unauthenticated" };
  const controller = new AbortController();
  const check = () => {
    if (!valid()) controller.abort();
  };
  const stopIdentity = identities.subscribe(check);
  const stopRun = source.subscribe(check);
  try {
    if (!valid()) return { status: "revoked" };
    try {
      const value = await work(context, controller.signal);
      return controller.signal.aborted || !valid()
        ? { status: "revoked" }
        : { status: "ok", value };
    } catch (error) {
      if (controller.signal.aborted || !valid()) return { status: "revoked" };
      throw error;
    }
  } finally {
    stopIdentity();
    stopRun();
  }
}
