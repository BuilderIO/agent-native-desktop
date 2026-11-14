import { Directory, File, Paths } from "expo-file-system";

import type { AppSnapshot, SnapshotStorage } from "./snapshotCache";

interface SavedEntry {
  readonly key: string;
  readonly file: string;
  readonly capturedAt: number;
  readonly lastUsedAt: number;
}

const directory = () => new Directory(Paths.cache, "workspace-app-snapshots");
const indexFile = () => new File(directory(), "index.json");

/** Pictures are named by file only: the cache folder's full path changes when the app updates. */
const nameOf = (uri: string) => decodeURIComponent(uri.slice(uri.lastIndexOf("/") + 1));

export const ensureSnapshotDirectory = () => {
  const dir = directory();
  dir.create({ intermediates: true, idempotent: true });
  return dir;
};

/** Where a freshly captured picture is kept; the name is new each time so image caches never go stale. */
export function snapshotFileFor(key: string, stamp: number): File {
  const slug = key.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
  return new File(ensureSnapshotDirectory(), `${slug}-${stamp}.jpg`);
}

export const diskSnapshotStorage: SnapshotStorage = {
  async loadIndex() {
    const file = indexFile();
    if (!file.exists) return [];
    const saved = JSON.parse(await file.text()) as ReadonlyArray<SavedEntry>;
    return saved.flatMap((entry): AppSnapshot[] => {
      const picture = new File(directory(), entry.file);
      return picture.exists
        ? [
            {
              ...entry,
              uri: picture.uri,
              capturedAt: entry.capturedAt,
              lastUsedAt: entry.lastUsedAt,
            },
          ]
        : [];
    });
  },
  async saveIndex(entries) {
    ensureSnapshotDirectory();
    const file = indexFile();
    if (!file.exists) file.create();
    const saved: SavedEntry[] = entries.map((entry) => ({
      key: entry.key,
      file: nameOf(entry.uri),
      capturedAt: entry.capturedAt,
      lastUsedAt: entry.lastUsedAt,
    }));
    file.write(JSON.stringify(saved));
  },
  async removeFile(uri) {
    const file = new File(uri);
    if (file.exists) file.delete();
  },
};
