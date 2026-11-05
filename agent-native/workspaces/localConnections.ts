import * as NodePath from "node:path";
import { LocalWorkspace } from "./local.ts";
import {
  connectionKey,
  type AtomicStorage,
  type Connection,
  type Identity,
  type ManifestSource,
  type Result,
  type WorkspaceService,
} from "./service.ts";

export class LocalConnections implements ManifestSource {
  private readonly locals = new Map<string, LocalWorkspace>();
  private readonly listeners = new Set<() => void>();
  private readonly storage: AtomicStorage;
  private service: WorkspaceService | undefined;
  private closed = false;
  private queue: Promise<void> = Promise.resolve();
  private mutations: Promise<void> = Promise.resolve();
  constructor(storage: AtomicStorage) {
    this.storage = storage;
  }
  folders(): readonly string[] {
    return [...this.locals.keys()];
  }
  current(c: Connection): Result<Identity> {
    for (const local of this.locals.values()) {
      const result = local.current(c);
      if (result.status === "ok") return result;
    }
    return { status: "unavailable" };
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async read(c: Connection, identity: Identity, signal: AbortSignal): Promise<Result<unknown>> {
    for (const local of this.locals.values()) {
      if (local.current(c).status === "ok") return local.read(c, identity, signal);
    }
    return { status: "unavailable" };
  }
  async attach(service: WorkspaceService): Promise<void> {
    this.service = service;
    const raw = await this.storage.load();
    if (raw === null) return;
    const folders: unknown = JSON.parse(raw);
    if (
      !Array.isArray(folders) ||
      folders.some((folder) => typeof folder !== "string" || !NodePath.isAbsolute(folder))
    )
      throw new Error("Invalid local connections");
    for (const folder of folders) await this.add(folder, false);
  }
  add(folder: string, persist = true): Promise<Result<undefined>> {
    const next = this.mutations.then(() => this.addFolder(folder, persist));
    this.mutations = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
  private async addFolder(folder: string, persist: boolean): Promise<Result<undefined>> {
    if (this.closed) return { status: "unavailable" };
    if (!NodePath.isAbsolute(folder)) return { status: "unreadable" };
    let local = this.locals.get(folder);
    if (!local) {
      local = new LocalWorkspace(folder);
      this.locals.set(folder, local);
      local.subscribe(() => {
        for (const listener of this.listeners) listener();
        void this.sync(folder, local!);
      });
      if (persist) {
        try {
          await this.storage.replace(JSON.stringify([...this.locals.keys()]));
        } catch (error) {
          this.locals.delete(folder);
          local.dispose();
          throw error;
        }
      }
      if (this.closed) {
        local.dispose();
        return { status: "unavailable" };
      }
      local.start();
    }
    const state = await local.refresh();
    await this.sync(folder, local);
    return state.status === "ok" ? { status: "ok", value: undefined } : { status: "unavailable" };
  }
  private sync(folder: string, local: LocalWorkspace): Promise<void> {
    const next = this.queue.then(async () => {
      const service = this.service;
      if (!service) return;
      const state = await local.refresh();
      if (state.status !== "ok") return;
      for (const old of service.list()) {
        if (
          old.connection.kind === "local-private" &&
          old.connection.workspaceId === state.connection.workspaceId &&
          connectionKey(old.connection) !== connectionKey(state.connection)
        )
          await service.remove(old.connection);
      }
      const existing = service
        .list()
        .some((m) => connectionKey(m.connection) === connectionKey(state.connection));
      if (!existing)
        await service.putMetadata({
          connection: state.connection,
          label: NodePath.basename(folder),
        });
      else await service.refresh(state.connection);
    });
    this.queue = next.catch(() => {});
    return next;
  }
  async retry(): Promise<void> {
    for (const [folder, local] of this.locals) {
      await local.refresh();
      await this.sync(folder, local);
    }
  }
  dispose(): void {
    this.closed = true;
    this.service = undefined;
    for (const local of this.locals.values()) local.dispose();
    this.locals.clear();
    this.listeners.clear();
  }
}
