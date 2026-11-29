export interface BrowserBookmark {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly createdAt: number;
}

export interface BrowserHistoryEntry {
  readonly url: string;
  readonly title: string;
  readonly lastVisitedAt: number;
  readonly visitCount: number;
}

export interface OmniboxTab {
  readonly tabId: string;
  readonly url: string;
  readonly title: string;
}

export type OmniboxSuggestion =
  | { readonly kind: "tab"; readonly url: string; readonly title: string; readonly tabId: string }
  | { readonly kind: "bookmark"; readonly url: string; readonly title: string }
  | { readonly kind: "history"; readonly url: string; readonly title: string };

export const BROWSER_HISTORY_LIMIT = 5000;
const BROWSER_BOOKMARK_LIMIT = 2000;
const URL_LENGTH_LIMIT = 2048;
const TITLE_LENGTH_LIMIT = 300;
const DAY_MS = 86_400_000;

/**
 * The identity of a page in the library: http(s) only, without credentials or a fragment.
 * Null for anything the library must not keep (about:, file:, data:, javascript:).
 */
export function libraryUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  parsed.username = "";
  parsed.password = "";
  parsed.hash = "";
  return parsed.href.length > URL_LENGTH_LIMIT ? null : parsed.href;
}

const clipTitle = (title: string) => title.trim().slice(0, TITLE_LENGTH_LIMIT);

export function displayHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Newest first; a repeat visit moves the page to the top and keeps its count. */
export function recordVisit(
  entries: ReadonlyArray<BrowserHistoryEntry>,
  visit: { readonly url: string; readonly title: string; readonly at: number },
): ReadonlyArray<BrowserHistoryEntry> {
  const url = libraryUrl(visit.url);
  if (url === null) return entries;
  const previous = entries.find((entry) => entry.url === url);
  const next: BrowserHistoryEntry = {
    url,
    // A page that has not titled itself yet must not erase the title it earned before.
    title: clipTitle(visit.title) || previous?.title || "",
    lastVisitedAt: visit.at,
    visitCount: (previous?.visitCount ?? 0) + 1,
  };
  return [next, ...entries.filter((entry) => entry.url !== url)].slice(0, BROWSER_HISTORY_LIMIT);
}

/** A page whose title arrived after its visit was recorded. */
export function retitleVisit(
  entries: ReadonlyArray<BrowserHistoryEntry>,
  rawUrl: string,
  title: string,
): ReadonlyArray<BrowserHistoryEntry> {
  const url = libraryUrl(rawUrl);
  const clipped = clipTitle(title);
  if (url === null || clipped === "") return entries;
  const index = entries.findIndex((entry) => entry.url === url);
  const entry = entries[index];
  if (entry === undefined || entry.title === clipped) return entries;
  return entries.map((candidate, at) =>
    at === index ? { ...candidate, title: clipped } : candidate,
  );
}

export function clearHistorySince(
  entries: ReadonlyArray<BrowserHistoryEntry>,
  since: number | null,
): ReadonlyArray<BrowserHistoryEntry> {
  return since === null ? [] : entries.filter((entry) => entry.lastVisitedAt < since);
}

export function toggleBookmark(
  bookmarks: ReadonlyArray<BrowserBookmark>,
  page: { readonly url: string; readonly title: string; readonly id: string; readonly at: number },
): ReadonlyArray<BrowserBookmark> {
  const url = libraryUrl(page.url);
  if (url === null) return bookmarks;
  if (bookmarks.some((bookmark) => bookmark.url === url)) {
    return bookmarks.filter((bookmark) => bookmark.url !== url);
  }
  const added: BrowserBookmark = {
    id: page.id,
    url,
    title: clipTitle(page.title) || displayHost(url),
    createdAt: page.at,
  };
  return [added, ...bookmarks].slice(0, BROWSER_BOOKMARK_LIMIT);
}

export function isBookmarked(bookmarks: ReadonlyArray<BrowserBookmark>, rawUrl: string): boolean {
  const url = libraryUrl(rawUrl);
  return url !== null && bookmarks.some((bookmark) => bookmark.url === url);
}

/** Visits weighted by how recent the last one was: a page visited daily outranks one visited often last year. */
export function frecency(entry: BrowserHistoryEntry, now: number): number {
  const ageDays = Math.max(0, now - entry.lastVisitedAt) / DAY_MS;
  return Math.log2(entry.visitCount + 1) / (1 + ageDays / 7);
}

const tokensOf = (query: string) => query.toLowerCase().split(/\s+/u).filter(Boolean);

function searchable(url: string, title: string): string {
  try {
    const parsed = new URL(url);
    return `${title} ${parsed.hostname} ${parsed.pathname}`.toLowerCase();
  } catch {
    return `${title} ${url}`.toLowerCase();
  }
}

/**
 * Ranked address bar suggestions: open tabs first, then bookmarks, then history by frecency.
 * Every word of the query must appear in a page's title, host or path.
 */
export function suggestOmnibox(input: {
  readonly query: string;
  readonly tabs: ReadonlyArray<OmniboxTab>;
  readonly bookmarks: ReadonlyArray<BrowserBookmark>;
  readonly history: ReadonlyArray<BrowserHistoryEntry>;
  readonly now: number;
  readonly limit?: number;
}): ReadonlyArray<OmniboxSuggestion> {
  const tokens = tokensOf(input.query);
  if (tokens.length === 0) return [];
  const limit = input.limit ?? 8;
  const matches = (url: string, title: string) => {
    const haystack = searchable(url, title);
    return tokens.every((token) => haystack.includes(token));
  };
  const hostBoost = (url: string) => (displayHost(url).startsWith(tokens[0] ?? "") ? 5 : 0);
  const scored: Array<{ readonly score: number; readonly suggestion: OmniboxSuggestion }> = [];
  for (const tab of input.tabs) {
    const url = libraryUrl(tab.url);
    if (url !== null && matches(url, tab.title)) {
      scored.push({
        score: 300 + hostBoost(url),
        suggestion: { kind: "tab", url, title: tab.title, tabId: tab.tabId },
      });
    }
  }
  for (const bookmark of input.bookmarks) {
    if (matches(bookmark.url, bookmark.title)) {
      scored.push({
        score: 200 + hostBoost(bookmark.url),
        suggestion: { kind: "bookmark", url: bookmark.url, title: bookmark.title },
      });
    }
  }
  for (const entry of input.history) {
    if (matches(entry.url, entry.title)) {
      scored.push({
        score: 100 + hostBoost(entry.url) + frecency(entry, input.now),
        suggestion: { kind: "history", url: entry.url, title: entry.title },
      });
    }
  }
  scored.sort((left, right) => right.score - left.score);
  const seen = new Set<string>();
  const result: OmniboxSuggestion[] = [];
  for (const { suggestion } of scored) {
    // The best-ranked kind for a page wins, so a bookmarked open tab shows once, as the tab.
    if (seen.has(suggestion.url)) continue;
    seen.add(suggestion.url);
    result.push(suggestion);
    if (result.length === limit) break;
  }
  return result;
}

/** The pages a new-tab page shows: the most used recent pages, one per site. */
export function topSites(
  history: ReadonlyArray<BrowserHistoryEntry>,
  now: number,
  limit = 8,
): ReadonlyArray<BrowserHistoryEntry> {
  const bySite = new Map<string, BrowserHistoryEntry>();
  const ranked = [...history].sort((left, right) => frecency(right, now) - frecency(left, now));
  for (const entry of ranked) {
    const site = displayHost(entry.url);
    if (!bySite.has(site)) bySite.set(site, entry);
    if (bySite.size === limit) break;
  }
  return [...bySite.values()];
}

export function isBookmarkRecord(value: unknown): value is BrowserBookmark {
  const bookmark = value as BrowserBookmark | null;
  return (
    typeof bookmark?.id === "string" &&
    typeof bookmark.title === "string" &&
    typeof bookmark.createdAt === "number" &&
    typeof bookmark.url === "string" &&
    libraryUrl(bookmark.url) === bookmark.url
  );
}

export function isHistoryRecord(value: unknown): value is BrowserHistoryEntry {
  const entry = value as BrowserHistoryEntry | null;
  return (
    typeof entry?.title === "string" &&
    typeof entry.lastVisitedAt === "number" &&
    Number.isSafeInteger(entry.visitCount) &&
    typeof entry.url === "string" &&
    libraryUrl(entry.url) === entry.url
  );
}
