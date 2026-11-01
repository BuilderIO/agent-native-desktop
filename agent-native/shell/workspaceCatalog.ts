export type Connection = Readonly<{
  authority: string;
  workspaceId: string;
  kind: "hosted" | "local-private";
}>;
export type Metadata = Readonly<{ connection: Connection; label: string }>;
export type Failure = "unavailable" | "unsupported" | "unreadable" | "unauthenticated" | "revoked";
export type Result<T> = { status: "ok"; value: T } | { status: Failure };
export type Snapshot = Readonly<{
  status: Failure | "loading" | "ok";
  apps: readonly Readonly<{
    id: string;
    path: string;
    url: string;
    name?: string;
    icon?: string;
    profileId?: string;
  }>[];
  selected: string | null;
}>;
export interface WorkspaceBridge {
  addLocal?(): Promise<"ok" | "cancelled" | "unavailable">;
  retryLocal?(): Promise<void>;
  list(): Promise<readonly Metadata[]>;
  snapshot(connection: Connection): Promise<Snapshot>;
  select(connection: Connection, appId: string | null): Promise<Result<undefined>>;
  subscribe(listener: () => void): () => void;
}
// Every notification invalidates pending IPC reads, including logout and connection changes.
export function observeCatalog(
  bridge: WorkspaceBridge,
  publish: (
    state:
      | { status: "ok"; rows: readonly { metadata: Metadata; snapshot: Snapshot }[] }
      | { status: "unavailable" | "unreadable"; rows: readonly [] },
  ) => void,
): () => void {
  let generation = 0;
  let closed = false;
  const refresh = async () => {
    const version = ++generation;
    try {
      const metadata = await bridge.list();
      if (!Array.isArray(metadata)) {
        if (!closed && version === generation) publish({ status: "unreadable", rows: [] });
        return;
      }
      const rows = await Promise.all(
        metadata.map(async (item) => ({
          metadata: item,
          snapshot: await bridge.snapshot(item.connection),
        })),
      );
      if (!closed && version === generation) publish({ status: "ok", rows });
    } catch {
      if (!closed && version === generation) publish({ status: "unavailable", rows: [] });
    }
  };
  const unsubscribe = bridge.subscribe(() => {
    void refresh();
  });
  void refresh();
  return () => {
    closed = true;
    generation++;
    unsubscribe();
  };
}
