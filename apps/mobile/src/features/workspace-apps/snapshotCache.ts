/** One saved picture of an app's last screen. */
export interface AppSnapshot {
  readonly key: string;
  readonly uri: string;
  readonly capturedAt: number;
  readonly lastUsedAt: number;
}

/** Where pictures live between launches. Kept apart so the cache rules stay testable. */
export interface SnapshotStorage {
  readonly loadIndex: () => Promise<ReadonlyArray<AppSnapshot>>;
  readonly saveIndex: (entries: ReadonlyArray<AppSnapshot>) => Promise<void>;
  readonly removeFile: (uri: string) => Promise<void>;
}

export const SNAPSHOT_MAX_ENTRIES = 12;
export const SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Small LRU of app pictures: a synchronous in-memory index in front of files on disk, so the
 * poster for an app can render on the first frame of its launch.
 */
export function createSnapshotCache(options: {
  readonly storage: SnapshotStorage;
  readonly maxEntries?: number;
  readonly ttlMs?: number;
  readonly now?: () => number;
}) {
  const { storage } = options;
  const maxEntries = options.maxEntries ?? SNAPSHOT_MAX_ENTRIES;
  const ttlMs = options.ttlMs ?? SNAPSHOT_TTL_MS;
  const now = options.now ?? Date.now;
  const entries = new Map<string, AppSnapshot>();
  const listeners = new Set<() => void>();
  let version = 0;
  let hydrated = false;

  const changed = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const persist = () => storage.saveIndex([...entries.values()]).catch(() => undefined);
  const drop = (entry: AppSnapshot) => {
    entries.delete(entry.key);
    void storage.removeFile(entry.uri).catch(() => undefined);
  };
  const fresh = (entry: AppSnapshot) => now() - entry.capturedAt <= ttlMs;

  return {
    /** The picture to show for an app right now, or null once it is older than the TTL. */
    get(key: string): AppSnapshot | null {
      const entry = entries.get(key);
      if (!entry) return null;
      // A stale picture is only ignored here; it is removed the next time the cache is rewritten.
      return fresh(entry) ? entry : null;
    },
    /** Keeps the newest picture of an app and forgets the rest beyond the cap, least recent first. */
    put(key: string, uri: string): void {
      const stamp = now();
      for (const entry of entries.values()) if (!fresh(entry) && entry.key !== key) drop(entry);
      const previous = entries.get(key);
      if (previous && previous.uri !== uri)
        void storage.removeFile(previous.uri).catch(() => undefined);
      entries.delete(key);
      entries.set(key, { key, uri, capturedAt: stamp, lastUsedAt: stamp });
      while (entries.size > maxEntries) {
        const oldest = [...entries.values()].reduce((a, b) =>
          a.lastUsedAt <= b.lastUsedAt ? a : b,
        );
        drop(oldest);
      }
      changed();
      void persist();
    },
    /** Marks a picture as used so it outlasts older ones when the cache is full. */
    touch(key: string): void {
      const entry = entries.get(key);
      if (!entry) return;
      entries.set(key, { ...entry, lastUsedAt: now() });
      void persist();
    },
    /** Forgets one app's picture, or all of them (for example after signing in as someone else). */
    invalidate(key?: string): void {
      const doomed = key === undefined ? [...entries.values()] : [entries.get(key)];
      let any = false;
      for (const entry of doomed) {
        if (!entry) continue;
        drop(entry);
        any = true;
      }
      if (any) {
        changed();
        void persist();
      }
    },
    /** Loads the saved index once; anything stale or capped out is dropped. */
    async hydrate(): Promise<void> {
      if (hydrated) return;
      hydrated = true;
      const saved = await storage.loadIndex().catch(() => []);
      // A picture put before the index finished loading is newer than anything saved.
      for (const entry of saved) if (!entries.has(entry.key)) entries.set(entry.key, entry);
      for (const entry of entries.values()) if (!fresh(entry)) drop(entry);
      while (entries.size > maxEntries) {
        drop([...entries.values()].reduce((a, b) => (a.lastUsedAt <= b.lastUsedAt ? a : b)));
      }
      changed();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
    size: () => entries.size,
  };
}

export type SnapshotCache = ReturnType<typeof createSnapshotCache>;
