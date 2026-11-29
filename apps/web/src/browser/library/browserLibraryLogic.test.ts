import { describe, expect, it } from "vite-plus/test";

import {
  BROWSER_HISTORY_LIMIT,
  type BrowserBookmark,
  type BrowserHistoryEntry,
  clearHistorySince,
  frecency,
  isBookmarkRecord,
  isBookmarked,
  isHistoryRecord,
  libraryUrl,
  recordVisit,
  retitleVisit,
  suggestOmnibox,
  toggleBookmark,
  topSites,
} from "./browserLibraryLogic";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 29);

const entry = (
  url: string,
  title: string,
  visitCount = 1,
  lastVisitedAt = NOW,
): BrowserHistoryEntry => ({ url, title, visitCount, lastVisitedAt });

describe("libraryUrl", () => {
  it("keeps http(s) pages and drops credentials and fragments", () => {
    expect(libraryUrl("https://user:secret@example.com/a?b=1#frag")).toBe(
      "https://example.com/a?b=1",
    );
  });

  it.each([
    "about:blank",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,hi",
    "nope",
  ])("refuses %s", (raw) => {
    expect(libraryUrl(raw)).toBeNull();
  });

  it("refuses a URL too long to keep", () => {
    expect(libraryUrl(`https://example.com/${"a".repeat(3000)}`)).toBeNull();
  });
});

describe("recordVisit", () => {
  it("moves a repeat visit to the top and counts it", () => {
    const first = recordVisit([], { url: "https://a.example/", title: "A", at: 1 });
    const both = recordVisit(first, { url: "https://b.example/", title: "B", at: 2 });
    const again = recordVisit(both, { url: "https://a.example/#top", title: "A", at: 3 });
    expect(again.map((item) => item.url)).toEqual(["https://a.example/", "https://b.example/"]);
    expect(again[0]).toMatchObject({ visitCount: 2, lastVisitedAt: 3 });
  });

  it("keeps the earned title when a revisit arrives untitled", () => {
    const first = recordVisit([], { url: "https://a.example/", title: "Earned", at: 1 });
    const again = recordVisit(first, { url: "https://a.example/", title: " ", at: 2 });
    expect(again[0]?.title).toBe("Earned");
  });

  it("ignores pages the library must not keep", () => {
    const entries = [entry("https://a.example/", "A")];
    expect(recordVisit(entries, { url: "about:blank", title: "", at: 1 })).toBe(entries);
  });

  it("caps the history", () => {
    let entries: ReadonlyArray<BrowserHistoryEntry> = [];
    for (let index = 0; index < BROWSER_HISTORY_LIMIT + 5; index += 1) {
      entries = recordVisit(entries, { url: `https://e.example/${index}`, title: "", at: index });
    }
    expect(entries).toHaveLength(BROWSER_HISTORY_LIMIT);
    expect(entries[0]?.url).toBe(`https://e.example/${BROWSER_HISTORY_LIMIT + 4}`);
  });
});

describe("retitleVisit", () => {
  it("fills in a title that arrived after the visit", () => {
    const entries = [entry("https://a.example/", "")];
    expect(retitleVisit(entries, "https://a.example/", "Late")[0]?.title).toBe("Late");
  });

  it("leaves history alone for an unknown page or an empty title", () => {
    const entries = [entry("https://a.example/", "A")];
    expect(retitleVisit(entries, "https://b.example/", "B")).toBe(entries);
    expect(retitleVisit(entries, "https://a.example/", "  ")).toBe(entries);
  });
});

describe("clearHistorySince", () => {
  it("clears everything without a cutoff and only recent entries with one", () => {
    const entries = [
      entry("https://new.example/", "n", 1, NOW),
      entry("https://old.example/", "o", 1, NOW - 3 * DAY),
    ];
    expect(clearHistorySince(entries, null)).toEqual([]);
    expect(clearHistorySince(entries, NOW - DAY).map((item) => item.url)).toEqual([
      "https://old.example/",
    ]);
  });
});

describe("bookmarks", () => {
  const page = { url: "https://a.example/x#y", title: "A page", id: "b1", at: 5 };

  it("adds a page once and removes it on the second toggle", () => {
    const added = toggleBookmark([], page);
    expect(added).toEqual([
      { id: "b1", url: "https://a.example/x", title: "A page", createdAt: 5 },
    ]);
    expect(isBookmarked(added, "https://a.example/x")).toBe(true);
    expect(toggleBookmark(added, { ...page, id: "b2" })).toEqual([]);
  });

  it("falls back to the host when the page has no title", () => {
    expect(toggleBookmark([], { ...page, title: "" })[0]?.title).toBe("a.example");
  });

  it("does not bookmark internal pages", () => {
    const bookmarks: ReadonlyArray<BrowserBookmark> = [];
    expect(toggleBookmark(bookmarks, { ...page, url: "about:blank" })).toBe(bookmarks);
  });
});

describe("frecency and topSites", () => {
  it("ranks a daily page over an old heavily visited one", () => {
    const daily = entry("https://daily.example/", "d", 6, NOW);
    const stale = entry("https://stale.example/", "s", 30, NOW - 200 * DAY);
    expect(frecency(daily, NOW)).toBeGreaterThan(frecency(stale, NOW));
  });

  it("shows one page per site", () => {
    const sites = topSites(
      [
        entry("https://www.a.example/one", "one", 9),
        entry("https://a.example/two", "two", 2),
        entry("https://b.example/", "b", 1),
      ],
      NOW,
    );
    expect(sites.map((site) => site.title)).toEqual(["one", "b"]);
  });
});

describe("suggestOmnibox", () => {
  const history = [
    entry("https://docs.example.com/guide", "Guide to docs", 4),
    entry("https://news.example.org/", "News", 1),
  ];
  const bookmarks: ReadonlyArray<BrowserBookmark> = [
    { id: "1", url: "https://docs.example.com/guide", title: "Guide to docs", createdAt: 1 },
    { id: "2", url: "https://mail.example.net/", title: "Mail", createdAt: 1 },
  ];

  it("returns nothing for an empty query", () => {
    expect(suggestOmnibox({ query: "  ", tabs: [], bookmarks, history, now: NOW })).toEqual([]);
  });

  it("ranks open tabs above bookmarks above history and shows a page once", () => {
    const tabs = [{ tabId: "t1", url: "https://docs.example.com/guide", title: "Guide to docs" }];
    const result = suggestOmnibox({ query: "docs", tabs, bookmarks, history, now: NOW });
    expect(result).toEqual([
      { kind: "tab", url: "https://docs.example.com/guide", title: "Guide to docs", tabId: "t1" },
    ]);

    const noTabs = suggestOmnibox({ query: "example", tabs: [], bookmarks, history, now: NOW });
    expect(noTabs.map((item) => item.kind)).toEqual(["bookmark", "bookmark", "history"]);
  });

  it("requires every word to match", () => {
    expect(suggestOmnibox({ query: "guide news", tabs: [], bookmarks, history, now: NOW })).toEqual(
      [],
    );
  });

  it("honours the limit", () => {
    expect(
      suggestOmnibox({ query: "example", tabs: [], bookmarks, history, now: NOW, limit: 1 }),
    ).toHaveLength(1);
  });
});

describe("persisted record guards", () => {
  it("accepts well-formed records and rejects tampered ones", () => {
    expect(isHistoryRecord(entry("https://a.example/", "A"))).toBe(true);
    expect(isHistoryRecord(entry("javascript:alert(1)", "A"))).toBe(false);
    expect(isHistoryRecord({ url: "https://a.example/" })).toBe(false);
    expect(isBookmarkRecord({ id: "1", url: "https://a.example/", title: "A", createdAt: 1 })).toBe(
      true,
    );
    expect(isBookmarkRecord({ id: 1, url: "https://a.example/", title: "A", createdAt: 1 })).toBe(
      false,
    );
    expect(isBookmarkRecord(null)).toBe(false);
  });
});
