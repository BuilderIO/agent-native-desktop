import { describe, expect, it, vi } from "vite-plus/test";

import { createSnapshotCache, type AppSnapshot, type SnapshotStorage } from "./snapshotCache";
import {
  createAppViewPool,
  liveCapForMemory,
  PRIME_REFRESH_MS,
  warmDepth,
  workspaceAppWarmOrder,
} from "./warmPool";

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

const ask = (requestId: number, url = "", reload = false) => ({ url, reload, requestId });
const hosted = (pool: ReturnType<typeof createAppViewPool>) =>
  pool.getState().apps.map((app) => app.baseUrl);

describe("app view pool", () => {
  it("fills the live cap from saved pins before defaults and keeps their load IDs when opened", () => {
    const catalog = ["mail", "calendar", "tasks", "fleet", "slides"].map((app) => ({
      app,
      baseUrl: `https://example.test/${app}`,
    }));
    const { pins, urls } = workspaceAppWarmOrder(
      [...catalog, { app: "browser", baseUrl: "agent-native://browser" }],
      ["browser", "unavailable", "fleet", "slides", "calendar"],
      2,
    );
    expect(pins).toEqual([catalog[3]!.baseUrl, catalog[4]!.baseUrl]);
    expect(urls).toEqual([...pins, ...catalog.slice(0, 3).map((app) => app.baseUrl)]);

    const pool = createAppViewPool({ liveCap: 2 });
    pool.start(urls, "top", pins);
    expect(hosted(pool)).toEqual(pins);
    expect(pool.getState().active).toBeNull();
    for (const [index, app] of pool.getState().apps.entries()) {
      pool.loaded(app.baseUrl, app.loadId);
      expect(pool.open(app.baseUrl, ask(index + 1, app.baseUrl))).toBe(app.loadId);
      pool.setActive(app.baseUrl);
    }
    expect(hosted(pool)).toEqual(pins);
  });

  it("fills remaining startup warm slots with Calendar, Docs, and Team Chat when pins are sparse or contain preview apps", () => {
    const catalog = [
      { app: "mail", baseUrl: "https://example.test/mail", preview: false },
      { app: "calendar", baseUrl: "https://example.test/calendar", preview: false },
      { app: "content", baseUrl: "https://example.test/content", preview: false },
      { app: "team-chat", baseUrl: "https://example.test/team-chat", preview: false },
      { app: "tasks", baseUrl: "https://example.test/tasks", preview: true },
      { app: "meeting-notes", baseUrl: "https://example.test/meeting-notes", preview: true },
    ];
    // Legacy saved pins had preview apps (tasks, meeting-notes) in slots 3-4: launch apps must win.
    const legacy = workspaceAppWarmOrder(
      catalog,
      ["mail", "calendar", "tasks", "meeting-notes"],
      8,
    );
    expect(legacy.pins).toEqual([
      "https://example.test/mail",
      "https://example.test/calendar",
      "https://example.test/content",
      "https://example.test/team-chat",
    ]);

    // Sparse pins (only Mail pinned) still warm Calendar, Docs, and Team Chat up to the 4-app startup cap.
    const sparse = workspaceAppWarmOrder(catalog, ["mail"], 8);
    expect(sparse.pins).toEqual([
      "https://example.test/mail",
      "https://example.test/calendar",
      "https://example.test/content",
      "https://example.test/team-chat",
    ]);
  });

  it("makes room for pins after an early open and evicts a fallback before a pin", () => {
    const pool = createAppViewPool({ liveCap: 3 });
    for (const [index, url] of URLS.slice(0, 3).entries()) pool.open(url, ask(index, url));
    pool.setActive(URLS[2]!);
    const pins = URLS.slice(3, 5);
    pool.start([...pins, ...URLS], "top", pins);
    expect(hosted(pool)).toEqual([URLS[2], ...pins]);

    pool.setActive(pins[0]!);
    pool.open(URLS[5]!, ask(10, URLS[5]!));
    expect(hosted(pool)).toEqual([...pins, URLS[5]]);
  });

  it("hosts at most liveCap pages and walks the rest one at a time", () => {
    const pool = createAppViewPool({ liveCap: 3 });
    pool.start(URLS, "all");
    expect(hosted(pool)).toEqual(URLS.slice(0, 3));
    expect(pool.getState().walking).toBeNull();
    for (const app of pool.getState().apps) pool.loaded(app.baseUrl, app.loadId);
    expect(pool.getState().walking).toBe(URLS[3]);
    pool.walked(URLS[3]!);
    expect(pool.getState().walking).toBe(URLS[4]);
    pool.walked(URLS[4]!);
    pool.walked(URLS[5]!);
    expect(pool.getState().walking).toBeNull();
    expect(pool.getState().queue).toEqual([]);
  });

  it("warms only the hosted pages at top depth, and nothing at none", () => {
    const pool = createAppViewPool({ liveCap: 2 });
    pool.start(URLS, "none");
    expect(pool.getState().phase).toBe("idle");
    pool.start(URLS, "top");
    expect(hosted(pool)).toEqual(URLS.slice(0, 2));
    expect(pool.getState().queue).toEqual([]);
  });

  it("opens an already hosted app without loading it again", () => {
    const pool = createAppViewPool({ liveCap: 3 });
    pool.start(URLS, "top");
    const [mail] = pool.getState().apps;
    pool.loaded(mail!.baseUrl, mail!.loadId);
    const loadId = pool.open(URLS[0]!, ask(1, URLS[0]!));
    expect(loadId).toBe(mail!.loadId);
    expect(pool.getState().apps[0]!.loadedId).toBe(mail!.loadId);
    expect(pool.open(URLS[0]!, ask(2, URLS[0]!))).toBe(mail!.loadId);
  });

  it("keeps stable mounted keys while switching among apps in the keep-alive pool", () => {
    const pool = createAppViewPool({ liveCap: 3 });
    const loadIds = new Map<string, number>();
    for (const [index, url] of URLS.slice(0, 3).entries()) {
      const loadId = pool.open(url!, ask(index + 1, url!));
      loadIds.set(url!, loadId);
      pool.setActive(url!);
    }

    pool.setActive(URLS[0]!);
    expect(pool.open(URLS[0]!, ask(10, URLS[0]!))).toBe(loadIds.get(URLS[0]!));
    pool.setActive(URLS[1]!);
    expect(pool.open(URLS[1]!, ask(11, URLS[1]!))).toBe(loadIds.get(URLS[1]!));
    expect(hosted(pool)).toEqual(URLS.slice(0, 3));
    expect(pool.getState().apps.map((app) => [app.baseUrl, app.loadId])).toEqual(
      URLS.slice(0, 3).map((url) => [url, loadIds.get(url!)]),
    );
  });

  it("reloads on an explicit reload or a deeper address, once per ask", () => {
    const pool = createAppViewPool({ liveCap: 3 });
    const first = pool.open(URLS[0]!, ask(1, URLS[0]!));
    const reloaded = pool.open(URLS[0]!, ask(2, URLS[0]!, true));
    expect(reloaded).toBeGreaterThan(first);
    expect(pool.open(URLS[0]!, ask(2, URLS[0]!, true))).toBe(reloaded);
    const deep = pool.open(URLS[0]!, ask(3, `${URLS[0]}/inbox`));
    expect(deep).toBeGreaterThan(reloaded);
    expect(pool.getState().apps[0]!.url).toBe(`${URLS[0]}/inbox`);
  });

  it("ignores a load report from a page that has since been asked to reload", () => {
    const pool = createAppViewPool({ liveCap: 3 });
    const first = pool.open(URLS[0]!, ask(1, URLS[0]!));
    pool.reload(URLS[0]!, `${URLS[0]}/other`);
    pool.loaded(URLS[0]!, first);
    expect(pool.getState().apps[0]!.loadedId).toBe(0);
  });

  it("evicts the least recently used page beyond the cap, never the shown one", () => {
    const pool = createAppViewPool({ liveCap: 2 });
    pool.open(URLS[0]!, ask(1, URLS[0]!));
    pool.open(URLS[1]!, ask(2, URLS[1]!));
    pool.setActive(URLS[0]!);
    pool.open(URLS[2]!, ask(3, URLS[2]!));
    expect(hosted(pool)).toEqual([URLS[0], URLS[2]]);
    pool.open(URLS[0]!, ask(4, URLS[0]!));
    pool.setActive(URLS[2]!);
    pool.open(URLS[3]!, ask(5, URLS[3]!));
    expect(hosted(pool)).toEqual([URLS[2], URLS[3]]);
  });

  it("keeps the shown page and drops the rest on a memory warning, then warms again after a reset", () => {
    const pool = createAppViewPool({ liveCap: 3 });
    pool.start(URLS, "all");
    pool.setActive(URLS[1]!);
    pool.release();
    expect(pool.getState()).toMatchObject({ phase: "released", walking: null, queue: [] });
    expect(hosted(pool)).toEqual([URLS[1]]);
    pool.start(URLS, "all");
    expect(pool.getState().phase).toBe("released");
    pool.reset();
    pool.start(URLS, "top");
    expect(hosted(pool)).toEqual([URLS[1], URLS[0], URLS[2]]);
  });

  it("clears every page, shown or not, for a new session", () => {
    const pool = createAppViewPool({ liveCap: 3 });
    pool.start(URLS, "all");
    pool.setActive(URLS[0]!);
    pool.clear();
    expect(hosted(pool)).toEqual([]);
    expect(pool.getState().phase).toBe("released");
  });

  it("does not start walking until the hosted pages have settled", () => {
    const pool = createAppViewPool({ liveCap: 1 });
    pool.start(URLS, "all");
    expect(pool.getState().walking).toBeNull();
    const [mail] = pool.getState().apps;
    pool.failed(mail!.baseUrl, mail!.loadId);
    expect(pool.getState().walking).toBe(URLS[1]);
  });

  it("starts loading a chosen app before its screen exists, and takes it off the walk", () => {
    const pool = createAppViewPool({ liveCap: 3 });
    pool.start(URLS, "all");
    pool.prepare(URLS[5]!);
    expect(hosted(pool)).toContain(URLS[5]);
    expect(pool.getState().queue).not.toContain(URLS[5]);
  });
});

describe("warm sizing", () => {
  it("scales the live cap with device memory", () => {
    const gib = 1024 ** 3;
    expect(liveCapForMemory(12 * gib)).toBe(8);
    expect(liveCapForMemory(8 * gib)).toBe(8);
    expect(liveCapForMemory(6 * gib)).toBe(6);
    expect(liveCapForMemory(4 * gib)).toBe(3);
    expect(liveCapForMemory(3 * gib)).toBe(1);
    expect(liveCapForMemory(null)).toBe(2);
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

it("only mounts an editor after a typed launch, and reuses its live page until reload", () => {
  const pool = createAppViewPool({ liveCap: 2 });
  const url = "agent-native://editor/web/t3";
  const request = { url, requestId: 1, reload: false };
  pool.prepare(url);
  expect(pool.open(url, request)).toBe(0);
  expect(pool.getState().apps).toHaveLength(0);
  const open = { ...request, editor: { id: "t3" } };
  const first = pool.open(url, open);
  expect(first).toBeGreaterThan(0);
  expect(pool.open(url, { ...open, requestId: 2 })).toBe(first);
  expect(pool.getState().apps[0]?.loadedId).toBe(first);
  expect(pool.open(url, { ...open, reload: true, requestId: 3 })).toBeGreaterThan(first);
});
