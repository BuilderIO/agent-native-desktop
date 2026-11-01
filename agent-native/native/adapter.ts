export type Identity = Readonly<{ workspaceId: string; accountId: string; runId: string }>;
export type IdentitySource = {
  current(): Identity | null;
  subscribe(listener: () => void): () => void;
};
export type SnapshotTransport<T> = {
  snapshot(
    request: { id: number; command: "snapshot" },
    signal: AbortSignal,
  ): Promise<{ id: number; ok: boolean; result?: T; error?: string }>;
};

const same = (a: Identity | null, b: Identity) =>
  a !== null &&
  a.workspaceId === b.workspaceId &&
  a.accountId === b.accountId &&
  a.runId === b.runId;
const valid = (identity: Identity) =>
  [identity.workspaceId, identity.accountId, identity.runId].every(
    (part) => typeof part === "string" && part.trim().length > 0,
  );

export class NativeReadAdapter<T> {
  private active = new Map<object, { identity: Identity; abort: AbortController }>();
  private nextId = 0;
  private unsubscribe: () => void;
  private closed = false;
  private source: IdentitySource;
  private transport: SnapshotTransport<T>;

  constructor(source: IdentitySource, transport: SnapshotTransport<T>) {
    this.source = source;
    this.transport = transport;
    this.unsubscribe = source.subscribe(() => this.revokeChanged());
  }

  register(identity: Identity): object {
    if (this.closed || !valid(identity) || !same(this.source.current(), identity))
      throw new Error("Native identity unavailable or changed");
    const handle = Object.freeze({});
    this.active.set(handle, { identity: { ...identity }, abort: new AbortController() });
    return handle;
  }

  async snapshot(handle: object): Promise<T> {
    const entry = this.active.get(handle);
    if (!entry || this.closed || !same(this.source.current(), entry.identity)) {
      if (entry) this.revoke(handle);
      throw new Error("Native registration revoked or identity changed");
    }
    const id = ++this.nextId;
    const result = await this.transport.snapshot({ id, command: "snapshot" }, entry.abort.signal);
    if (
      entry.abort.signal.aborted ||
      this.active.get(handle) !== entry ||
      !same(this.source.current(), entry.identity)
    ) {
      this.revoke(handle);
      throw new Error("Native registration revoked or identity changed");
    }
    if (result.id !== id || result.ok !== true || result.result === undefined)
      throw new Error(result.error || "Invalid native helper response");
    return result.result;
  }

  revoke(handle: object): void {
    const entry = this.active.get(handle);
    if (!entry) return;
    this.active.delete(handle);
    entry.abort.abort(new Error("Native registration revoked"));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe();
    for (const handle of this.active.keys()) this.revoke(handle);
  }

  private revokeChanged(): void {
    for (const [handle, entry] of this.active)
      if (!same(this.source.current(), entry.identity)) this.revoke(handle);
  }
}

export type ShortcutHost = {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
};
export class GlobalToggle {
  private registered = false;
  private unsubscribe: () => void = () => {};
  private disposed = false;
  private host: ShortcutHost;
  private accelerator: string;
  readonly error: string | null;

  constructor(
    host: ShortcutHost,
    accelerator: string,
    source: IdentitySource,
    identity: Identity,
    toggle: () => void,
  ) {
    this.host = host;
    this.accelerator = accelerator;
    if (!valid(identity) || !same(source.current(), identity))
      throw new Error("Shortcut identity unavailable or changed");
    const binding = { ...identity };
    this.unsubscribe = source.subscribe(() => {
      if (!same(source.current(), binding)) this.close();
    });
    try {
      this.registered = host.register(accelerator, () => {
        if (!this.disposed && same(source.current(), binding)) toggle();
        else this.close();
      });
      this.error = this.registered ? null : "Global shortcut registration failed";
    } catch (error) {
      this.error = `Global shortcut registration failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (this.disposed && this.registered) {
      this.registered = false;
      host.unregister(accelerator);
    }
    if (!this.registered || !same(source.current(), binding)) this.close();
  }

  close(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    if (this.registered) {
      this.registered = false;
      this.host.unregister(this.accelerator);
    }
  }
}
