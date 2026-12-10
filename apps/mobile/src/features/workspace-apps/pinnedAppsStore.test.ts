import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-file-system", () => ({
  File: vi.fn(),
  Paths: { document: "" },
}));

import {
  createOpenAppsStore,
  createPinnedAppsStore,
  DEFAULT_PINNED_APP_IDS,
  type PinnedAppsStorage,
} from "./pinnedAppsStore";

function memoryStorage(initial: ReadonlyArray<string> | null = null) {
  let saved: ReadonlyArray<string> | null = initial;
  const storage: PinnedAppsStorage = {
    load: async () => saved,
    save: async (ids) => {
      saved = ids;
    },
  };
  return { storage, read: () => saved };
}

describe("pinnedAppsStore", () => {
  it("defaults to sensible order with Mail first", () => {
    const { storage } = memoryStorage();
    const store = createPinnedAppsStore({ storage });
    expect(store.getPinnedIds()[0]).toBe("mail");
    expect(store.getPinnedIds()).toEqual(DEFAULT_PINNED_APP_IDS);
  });

  it("persists pin, unpin, and reorder across restarts", async () => {
    const { storage, read } = memoryStorage();
    const store1 = createPinnedAppsStore({ storage });
    store1.togglePin("merge");
    expect(store1.isPinned("merge")).toBe(true);
    store1.movePin("merge", 1);
    expect(store1.getPinnedIds().slice(0, 2)).toEqual(["mail", "merge"]);
    store1.togglePin("content");
    expect(store1.isPinned("content")).toBe(false);

    // Simulate restart by creating a new store backed by the same storage.
    const store2 = createPinnedAppsStore({ storage });
    await store2.hydrate();
    expect(store2.getPinnedIds()).toEqual(read());
    expect(store2.getPinnedIds().slice(0, 2)).toEqual(["mail", "merge"]);
    expect(store2.isPinned("content")).toBe(false);
  });

  it("never removes the last pinned app", () => {
    const { storage } = memoryStorage();
    const store = createPinnedAppsStore({ storage, defaults: ["mail"] });
    store.togglePin("mail");
    expect(store.getPinnedIds()).toEqual(["mail"]);
  });

  it("ignores unknown app ids and does not overwrite edits made before hydration", async () => {
    const { storage } = memoryStorage(["calendar", "unknown-app"]);
    const store = createPinnedAppsStore({ storage });
    store.setPinnedIds(["tasks", "mail", "bogus", "crm"]);
    await store.hydrate();
    expect(store.getPinnedIds()).toEqual(["tasks", "mail"]);
  });
});

describe("openAppsStore", () => {
  it("tracks open apps in order and cycles adjacent apps", () => {
    const store = createOpenAppsStore();
    store.recordOpen("mail");
    store.recordOpen("calendar");
    store.recordOpen("tasks");
    store.recordOpen("mail");
    expect(store.getOpenIds()).toEqual(["mail", "calendar", "tasks"]);
    expect(store.adjacentApp("mail", 1)?.app).toBe("calendar");
    expect(store.adjacentApp("tasks", 1)?.app).toBe("mail");
    expect(store.adjacentApp("mail", -1)?.app).toBe("tasks");
  });

  it("removes closed apps and updates cycling order", () => {
    const store = createOpenAppsStore();
    store.recordOpen("mail");
    store.recordOpen("calendar");
    store.recordOpen("tasks");
    store.closeOpen("calendar");
    expect(store.getOpenIds()).toEqual(["mail", "tasks"]);
    expect(store.adjacentApp("mail", 1)?.app).toBe("tasks");
    store.closeOpen("unknown");
    expect(store.getOpenIds()).toEqual(["mail", "tasks"]);
  });
});
