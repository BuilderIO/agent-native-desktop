import {
  type BrowserBookmark,
  type BrowserHistoryEntry,
  clearHistorySince,
  isBookmarkRecord,
  isHistoryRecord,
  recordVisit,
  retitleVisit,
  toggleBookmark,
} from "@t3tools/shared/browserLibrary";

import {
  NO_LOCAL_BROWSER_TABS,
  adjacentLocalBrowserTabId,
  closeLocalBrowserTab,
  closeOtherLocalBrowserTabs,
  isLocalBrowserTabs,
  openLocalBrowserTab,
  selectLocalBrowserTab,
  updateLocalBrowserTab,
  type LocalBrowserTabs,
} from "./localBrowserTabs";

export interface LocalBrowserData {
  readonly tabs: LocalBrowserTabs;
  readonly bookmarks: ReadonlyArray<BrowserBookmark>;
  readonly history: ReadonlyArray<BrowserHistoryEntry>;
}

export interface LocalBrowserStorage {
  load(): Promise<LocalBrowserData | null>;
  save(data: LocalBrowserData): Promise<void>;
}

const SAVE_DELAY_MS = 500;
const EMPTY: LocalBrowserData = { tabs: NO_LOCAL_BROWSER_TABS, bookmarks: [], history: [] };

export function readSavedLocalBrowser(raw: unknown): LocalBrowserData {
  const saved = raw as Partial<Record<keyof LocalBrowserData, unknown>> | null;
  return {
    tabs: isLocalBrowserTabs(saved?.tabs) ? saved.tabs : NO_LOCAL_BROWSER_TABS,
    bookmarks: Array.isArray(saved?.bookmarks) ? saved.bookmarks.filter(isBookmarkRecord) : [],
    history: Array.isArray(saved?.history) ? saved.history.filter(isHistoryRecord) : [],
  };
}

/**
 * Tabs, bookmarks and history of the browser on this phone. State changes at once and is saved
 * shortly after, so a burst of page loads writes the file once.
 */
export function createLocalBrowserStore(options: {
  readonly storage: LocalBrowserStorage;
  readonly now?: () => number;
  readonly newId: () => string;
  readonly saveDelayMs?: number;
}) {
  const now = options.now ?? Date.now;
  const newId = options.newId;
  let data: LocalBrowserData = EMPTY;
  let changedBeforeLoad = false;
  let loaded = false;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  // The page each tab last put in history, so a title arriving later is not a second visit.
  const recordedUrl = new Map<string, string>();
  // Session-only tab snapshots and desktop-site overrides (not persisted to disk).
  let tabThumbnails: Readonly<Record<string, string>> = {};
  let desktopModeTabIds: ReadonlyArray<string> = [];
  let snapshot = { ...data, loaded, tabThumbnails, desktopModeTabIds };
  const listeners = new Set<() => void>();

  const publish = () => {
    snapshot = { ...data, loaded, tabThumbnails, desktopModeTabIds };
    for (const listener of listeners) listener();
  };

  const flush = async (): Promise<void> => {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = null;
    await options.storage.save(data);
  };

  const commit = (next: LocalBrowserData) => {
    data = next;
    changedBeforeLoad = changedBeforeLoad || !loaded;
    publish();
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void options.storage.save(data).catch(() => {
        // The next change saves again; this session's state stays authoritative.
      });
    }, options.saveDelayMs ?? SAVE_DELAY_MS);
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** An unreadable file starts the browser empty; the next change replaces it. */
    async load(): Promise<void> {
      if (loaded) return;
      let saved: LocalBrowserData | null = null;
      try {
        saved = await options.storage.load();
      } catch {
        saved = null;
      }
      loaded = true;
      // Whatever the user did while the file was loading is newer than the file.
      if (saved !== null && !changedBeforeLoad) data = saved;
      publish();
    },
    flush,
    openTab(url?: string): string {
      const id = newId();
      commit({
        ...data,
        tabs: openLocalBrowserTab(data.tabs, url === undefined ? { id } : { id, url }),
      });
      return id;
    },
    selectTab: (id: string) => commit({ ...data, tabs: selectLocalBrowserTab(data.tabs, id) }),
    cycleTab(delta: -1 | 1): string | null {
      const next = adjacentLocalBrowserTabId(data.tabs, delta);
      if (next === null) return null;
      commit({ ...data, tabs: selectLocalBrowserTab(data.tabs, next) });
      return next;
    },
    closeTab(id: string) {
      recordedUrl.delete(id);
      if (id in tabThumbnails) {
        const nextThumbs = { ...tabThumbnails };
        delete nextThumbs[id];
        tabThumbnails = nextThumbs;
      }
      if (desktopModeTabIds.includes(id)) {
        desktopModeTabIds = desktopModeTabIds.filter((candidate) => candidate !== id);
      }
      commit({ ...data, tabs: closeLocalBrowserTab(data.tabs, id) });
    },
    closeOtherTabs(keepId: string) {
      for (const key of recordedUrl.keys()) {
        if (key !== keepId) recordedUrl.delete(key);
      }
      tabThumbnails = keepId in tabThumbnails ? { [keepId]: tabThumbnails[keepId]! } : {};
      desktopModeTabIds = desktopModeTabIds.includes(keepId) ? [keepId] : [];
      commit({ ...data, tabs: closeOtherLocalBrowserTabs(data.tabs, keepId) });
    },
    setTabThumbnail(id: string, uri: string | null) {
      const current = tabThumbnails[id];
      if (uri === null) {
        if (current === undefined) return;
        const next = { ...tabThumbnails };
        delete next[id];
        tabThumbnails = next;
        publish();
        return;
      }
      if (current === uri) return;
      tabThumbnails = { ...tabThumbnails, [id]: uri };
      publish();
    },
    toggleDesktopMode(id: string) {
      desktopModeTabIds = desktopModeTabIds.includes(id)
        ? desktopModeTabIds.filter((candidate) => candidate !== id)
        : [...desktopModeTabIds, id];
      publish();
    },
    /** The address the user chose for a tab, before the page reports it. */
    navigate: (id: string, url: string) =>
      commit({ ...data, tabs: updateLocalBrowserTab(data.tabs, id, { url }) }),
    /** A page the tab has loaded: the tab follows it, and history records the visit once. */
    pageLoaded(id: string, page: { readonly url: string; readonly title: string }) {
      if (!data.tabs.tabs.some((candidate) => candidate.id === id)) return;
      const sameVisit = recordedUrl.get(id) === page.url;
      recordedUrl.set(id, page.url);
      commit({
        ...data,
        tabs: updateLocalBrowserTab(data.tabs, id, { url: page.url, title: page.title }),
        history: sameVisit
          ? retitleVisit(data.history, page.url, page.title)
          : recordVisit(data.history, { ...page, at: now() }),
      });
    },
    toggleBookmark: (page: { readonly url: string; readonly title: string }) =>
      commit({
        ...data,
        bookmarks: toggleBookmark(data.bookmarks, { ...page, id: newId(), at: now() }),
      }),
    removeBookmark: (id: string) =>
      commit({ ...data, bookmarks: data.bookmarks.filter((bookmark) => bookmark.id !== id) }),
    clearHistory: (since: number | null) =>
      commit({ ...data, history: clearHistorySince(data.history, since) }),
  };
}

export type LocalBrowserStore = ReturnType<typeof createLocalBrowserStore>;
