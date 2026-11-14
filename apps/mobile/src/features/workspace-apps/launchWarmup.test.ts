import { describe, expect, it, vi } from "vite-plus/test";

import { createSnapshotCache, type AppSnapshot, type SnapshotStorage } from "./snapshotCache";
import { createWarmPool, liveCapForMemory, PRIME_REFRESH_MS, warmDepth } from "./warmPool";

const memoryStorage = (initial: ReadonlyArray<AppSnapshot> = []) => {
  const removed: string[] = [];
  const saved: Array<ReadonlyArray<AppSnapshot>> = [];
  const storage: SnapshotStorage = {
    loadIndex: async () => initial,
    saveIndex: async (entries) => {
      saved.push(entries);
    },
    removeFile: async (uri) => {
      removed.push(uri);
    },
  };
  return { storage, removed, saved };
};

describe("snapshot cache", () => {
  it("evicts the least recently used picture beyond the cap and deletes its file", () => {
    let clock = 0;
    const { storage, removed } = memoryStorage();
    const cache = createSnapshotCache({ storage, maxEntries: 2, now: () => clock });
    cache.put("mail", "file:///mail-1.jpg");
    clock = 1;
    cache.put("calendar", "file:///calendar-1.jpg");
    clock = 2;
    cache.touch("mail");
    clock = 3;
    cache.put("tasks", "file:///tasks-1.jpg");
    expect(cache.get("calendar")).toBeNull();
    expect(cache.get("mail")?.uri).toBe("file:///mail-1.jpg");
    expect(cache.get("tasks")?.uri).toBe("file:///tasks-1.jpg");
    expect(removed).toEqual(["file:///calendar-1.jpg"]);
  });

  it("replaces an app's picture and deletes the old file", () => {
    const { storage, removed } = memoryStorage();
    const cache = createSnapshotCache({ storage });
    cache.put("mail", "file:///mail-1.jpg");
    cache.put("mail", "file:///mail-2.jpg");
    expect(cache.get("mail")?.uri).toBe("file:///mail-2.jpg");
    expect(removed).toEqual(["file:///mail-1.jpg"]);
  });

  it("ignores a picture older than the TTL and removes it on the next write", () => {
    let clock = 0;
    const { storage, removed } = memoryStorage();
    const cache = createSnapshotCache({ storage, ttlMs: 100, now: () => clock });
    cache.put("mail", "file:///mail.jpg");
    clock = 101;
    expect(cache.get("mail")).toBeNull();
    cache.put("tasks", "file:///tasks.jpg");
    expect(removed).toEqual(["file:///mail.jpg"]);
  });

  it("hydrates saved pictures without overriding one captured meanwhile", async () => {
    const saved: AppSnapshot[] = [
      { key: "mail", uri: "file:///old-mail.jpg", capturedAt: 0, lastUsedAt: 0 },
      { key: "tasks", uri: "file:///tasks.jpg", capturedAt: 0, lastUsedAt: 0 },
    ];
    const { storage } = memoryStorage(saved);
    const cache = createSnapshotCache({ storage, now: () => 10 });
    cache.put("mail", "file:///new-mail.jpg");
    await cache.hydrate();
    expect(cache.get("mail")?.uri).toBe("file:///new-mail.jpg");
    expect(cache.get("tasks")?.uri).toBe("file:///tasks.jpg");
  });

  it("drops saved pictures past the cap when hydrating, and everything on invalidate", async () => {
    const saved: AppSnapshot[] = ["a", "b", "c"].map((key, index) => ({
      key,
      uri: `file:///${key}.jpg`,
      capturedAt: 0,
      lastUsedAt: index,
    }));
    const { storage, removed } = memoryStorage(saved);
    const cache = createSnapshotCache({ storage, maxEntries: 2, now: () => 5 });
    await cache.hydrate();
    expect(cache.size()).toBe(2);
    expect(removed).toEqual(["file:///a.jpg"]);
    cache.invalidate();
    expect(cache.size()).toBe(0);
    expect(removed).toEqual(["file:///a.jpg", "file:///b.jpg", "file:///c.jpg"]);
  });

  it("notifies subscribers when a picture lands", () => {
    const { storage } = memoryStorage();
    const cache = createSnapshotCache({ storage });
    const listener = vi.fn();
    cache.subscribe(listener);
    cache.put("mail", "file:///mail.jpg");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

const URLS = ["mail", "calendar", "tasks", "notes", "crm", "slides"].map((id) => `https://x/${id}`);

describe("warm pool", () => {
  it("keeps at most liveCap pages and walks the rest one at a time", () => {
    const pool = createWarmPool({ liveCap: 3 });
    pool.start(URLS, "all");
    expect(pool.getState().live.map((slot) => slot.baseUrl)).toEqual(URLS.slice(0, 3));
    expect(pool.getState().walking).toBeNull();
    for (const url of URLS.slice(0, 3)) pool.loaded(url);
    expect(pool.getState().walking).toBe(URLS[3]);
    pool.loaded(URLS[3]!);
    expect(pool.getState().walking).toBe(URLS[4]);
    pool.failed(URLS[4]!);
    expect(pool.getState().walking).toBe(URLS[5]);
    pool.loaded(URLS[5]!);
    expect(pool.getState().walking).toBeNull();
    expect(pool.getState().queue).toEqual([]);
    expect(pool.isWarmed(URLS[4]!)).toBe(false);
    expect(pool.isWarmed(URLS[5]!)).toBe(true);
  });

  it("warms only the live pages at top depth, and nothing at none", () => {
    const pool = createWarmPool({ liveCap: 2 });
    pool.start(URLS, "none");
    expect(pool.getState().phase).toBe("idle");
    pool.start(URLS, "top");
    expect(pool.getState().live).toHaveLength(2);
    expect(pool.getState().queue).toEqual([]);
  });

  it("releases every hidden page on a memory warning and runs again after a reset", () => {
    const pool = createWarmPool({ liveCap: 3 });
    pool.start(URLS, "all");
    pool.loaded(URLS[0]!);
    pool.release();
    expect(pool.getState()).toEqual({ phase: "released", live: [], walking: null, queue: [] });
    pool.start(URLS, "all");
    expect(pool.getState().phase).toBe("released");
    expect(pool.isWarmed(URLS[0]!)).toBe(true);
    pool.reset();
    pool.start(URLS, "top");
    expect(pool.getState().live).toHaveLength(3);
  });

  it("drops its own copy of an app when the panel opens it", () => {
    const pool = createWarmPool({ liveCap: 3 });
    pool.start(URLS, "all");
    pool.opened(URLS[1]!);
    pool.opened(URLS[4]!);
    expect(pool.getState().live.map((slot) => slot.baseUrl)).toEqual([URLS[0], URLS[2]]);
    expect(pool.getState().queue).toEqual([URLS[3], URLS[5]]);
  });

  it("does not start walking until the kept pages have settled", () => {
    const pool = createWarmPool({ liveCap: 1 });
    pool.start(URLS, "all");
    expect(pool.getState().walking).toBeNull();
    pool.opened(URLS[0]!);
    expect(pool.getState().walking).toBe(URLS[1]);
  });
});

describe("warm sizing", () => {
  it("scales the live cap with device memory", () => {
    const gib = 1024 ** 3;
    expect(liveCapForMemory(8 * gib)).toBe(3);
    expect(liveCapForMemory(4 * gib)).toBe(2);
    expect(liveCapForMemory(3 * gib)).toBe(1);
    expect(liveCapForMemory(null)).toBe(1);
  });

  it("primes everything once on a cheap connection and only the top apps otherwise", () => {
    const now = 10 * PRIME_REFRESH_MS;
    expect(warmDepth({ connected: false, cheap: true, primedAt: null, now })).toBe("none");
    expect(warmDepth({ connected: true, cheap: true, primedAt: null, now })).toBe("all");
    expect(warmDepth({ connected: true, cheap: false, primedAt: null, now })).toBe("top");
    expect(warmDepth({ connected: true, cheap: true, primedAt: now - 1000, now })).toBe("top");
    expect(
      warmDepth({ connected: true, cheap: true, primedAt: now - PRIME_REFRESH_MS - 1, now }),
    ).toBe("all");
  });
});
