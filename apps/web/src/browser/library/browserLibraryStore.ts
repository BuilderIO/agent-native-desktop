import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";
import { randomUUID } from "../../lib/utils";
import {
  type BrowserBookmark,
  type BrowserHistoryEntry,
  clearHistorySince,
  isBookmarkRecord,
  isHistoryRecord,
  libraryUrl,
  recordVisit,
  retitleVisit,
  toggleBookmark,
} from "@t3tools/shared/browserLibrary";

interface BrowserLibraryState {
  bookmarks: ReadonlyArray<BrowserBookmark>;
  history: ReadonlyArray<BrowserHistoryEntry>;
  /** Pages visited in a private tab never reach this store; callers skip them. */
  visit: (page: { url: string; title: string }) => void;
  retitle: (page: { url: string; title: string }) => void;
  toggleBookmark: (page: { url: string; title: string }) => void;
  removeBookmark: (id: string) => void;
  removeHistoryEntry: (url: string) => void;
  clearHistory: (since: number | null) => void;
}

export const useBrowserLibraryStore = create<BrowserLibraryState>()(
  persist(
    (set) => ({
      bookmarks: [],
      history: [],
      visit: (page) =>
        set((state) => ({ history: recordVisit(state.history, { ...page, at: Date.now() }) })),
      retitle: ({ url, title }) =>
        set((state) => ({ history: retitleVisit(state.history, url, title) })),
      toggleBookmark: (page) =>
        set((state) => ({
          bookmarks: toggleBookmark(state.bookmarks, {
            ...page,
            id: randomUUID(),
            at: Date.now(),
          }),
        })),
      removeBookmark: (id) =>
        set((state) => ({ bookmarks: state.bookmarks.filter((bookmark) => bookmark.id !== id) })),
      removeHistoryEntry: (url) => {
        const target = libraryUrl(url);
        set((state) => ({ history: state.history.filter((entry) => entry.url !== target) }));
      },
      clearHistory: (since) =>
        set((state) => ({ history: clearHistorySince(state.history, since) })),
    }),
    {
      name: "t3code:browser-library:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      version: 1,
      migrate: (persisted) => {
        const saved = persisted as Partial<
          Pick<BrowserLibraryState, "bookmarks" | "history">
        > | null;
        return {
          bookmarks: Array.isArray(saved?.bookmarks)
            ? saved.bookmarks.filter(isBookmarkRecord)
            : [],
          history: Array.isArray(saved?.history) ? saved.history.filter(isHistoryRecord) : [],
        };
      },
      partialize: ({ bookmarks, history }) => ({ bookmarks, history }),
    },
  ),
);
