import { describe, expect, it, vi } from "vite-plus/test";

import {
  createLocalBrowserStore,
  type LocalBrowserData,
  type LocalBrowserStorage,
} from "./localBrowserStore";
import { NO_LOCAL_BROWSER_TABS } from "./localBrowserTabs";

function memoryStorage(initial: LocalBrowserData | null = null) {
  const saved: LocalBrowserData[] = [];
  const storage: LocalBrowserStorage = {
    load: async () => initial,
    save: async (data) => {
      saved.push(data);
    },
  };
  return { storage, saved };
}

function makeStore(initial: LocalBrowserData | null = null) {
  const backing = memoryStorage(initial);
  let id = 0;
  let clock = 1_000;
  const store = createLocalBrowserStore({
    storage: backing.storage,
    newId: () => `id-${++id}`,
    now: () => (clock += 10),
    saveDelayMs: 0,
  });
  return { store, ...backing };
}

describe("local browser store", () => {
  it("opens tabs and records each page once, then follows its title", async () => {
    const { store } = makeStore();
    await store.load();
    const tab = store.openTab();
    store.navigate(tab, "https://example.com/");
    store.pageLoaded(tab, { url: "https://example.com/", title: "" });
    store.pageLoaded(tab, { url: "https://example.com/", title: "Example Domain" });
    const { history, tabs } = store.getSnapshot();
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      url: "https://example.com/",
      title: "Example Domain",
      visitCount: 1,
    });
    expect(tabs.tabs[0]).toMatchObject({ url: "https://example.com/", title: "Example Domain" });
  });

  it("counts a second page in the same tab as another visit", async () => {
    const { store } = makeStore();
    await store.load();
    const tab = store.openTab("https://a.example/");
    store.pageLoaded(tab, { url: "https://a.example/", title: "A" });
    store.pageLoaded(tab, { url: "https://b.example/", title: "B" });
    expect(store.getSnapshot().history.map((entry) => entry.url)).toEqual([
      "https://b.example/",
      "https://a.example/",
    ]);
  });

  it("never keeps a page the library refuses", async () => {
    const { store } = makeStore();
    await store.load();
    const tab = store.openTab();
    store.pageLoaded(tab, { url: "about:blank", title: "" });
    store.toggleBookmark({ url: "javascript:alert(1)", title: "x" });
    expect(store.getSnapshot().history).toEqual([]);
    expect(store.getSnapshot().bookmarks).toEqual([]);
  });

  it("bookmarks and unbookmarks a page", async () => {
    const { store } = makeStore();
    await store.load();
    store.toggleBookmark({ url: "https://example.com/", title: "Example" });
    expect(store.getSnapshot().bookmarks).toHaveLength(1);
    store.toggleBookmark({ url: "https://example.com/", title: "Example" });
    expect(store.getSnapshot().bookmarks).toEqual([]);
  });

  it("loads the saved state, unless the user already changed things while it loaded", async () => {
    const saved: LocalBrowserData = {
      tabs: {
        tabs: [{ id: "old", url: "https://old.example/", title: "Old" }],
        activeTabId: "old",
      },
      bookmarks: [],
      history: [],
    };
    const fresh = makeStore(saved);
    await fresh.store.load();
    expect(fresh.store.getSnapshot().tabs.activeTabId).toBe("old");

    const busy = makeStore(saved);
    busy.store.openTab("https://new.example/");
    await busy.store.load();
    expect(busy.store.getSnapshot().tabs.tabs.map((tab) => tab.url)).toEqual([
      "https://new.example/",
    ]);
    expect(busy.store.getSnapshot().loaded).toBe(true);
  });

  it("starts empty when the saved file cannot be read, and the next change replaces it", async () => {
    const saves: LocalBrowserData[] = [];
    const store = createLocalBrowserStore({
      storage: {
        load: async () => {
          throw new Error("unreadable");
        },
        save: async (data) => {
          saves.push(data);
        },
      },
      newId: () => "id",
      saveDelayMs: 0,
    });
    await store.load();
    expect(store.getSnapshot()).toMatchObject({ tabs: NO_LOCAL_BROWSER_TABS, loaded: true });
    store.openTab("https://example.com/");
    await store.flush();
    expect(saves.at(-1)?.tabs.tabs).toHaveLength(1);
  });

  it("saves once for a burst of changes", async () => {
    vi.useFakeTimers();
    try {
      const backing = memoryStorage();
      const store = createLocalBrowserStore({
        storage: backing.storage,
        newId: () => "id",
        saveDelayMs: 500,
      });
      await store.load();
      const tab = store.openTab("https://example.com/");
      store.pageLoaded(tab, { url: "https://example.com/", title: "Example" });
      store.pageLoaded(tab, { url: "https://example.com/two", title: "Two" });
      expect(backing.saved).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(500);
      expect(backing.saved).toHaveLength(1);
      expect(backing.saved[0]?.history).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells subscribers about each change and stops after unsubscribe", async () => {
    const { store } = makeStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    await store.load();
    store.openTab();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    store.openTab();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
