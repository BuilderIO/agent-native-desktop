import { displayHost, type BrowserHistoryEntry } from "@t3tools/shared/browserLibrary";

export interface SiteAccent {
  readonly bg: string;
  readonly fg: string;
  readonly letter: string;
  readonly host: string;
  readonly faviconUrl: string | null;
}

const DARK_PALETTE: ReadonlyArray<{ readonly bg: string; readonly fg: string }> = [
  { bg: "rgba(59, 130, 246, 0.20)", fg: "#60a5fa" },
  { bg: "rgba(16, 185, 129, 0.20)", fg: "#34d399" },
  { bg: "rgba(249, 115, 22, 0.20)", fg: "#fb923c" },
  { bg: "rgba(168, 85, 247, 0.20)", fg: "#c084fc" },
  { bg: "rgba(236, 72, 153, 0.20)", fg: "#f472b6" },
  { bg: "rgba(20, 184, 166, 0.20)", fg: "#2dd4bf" },
  { bg: "rgba(245, 158, 11, 0.20)", fg: "#fbbf24" },
  { bg: "rgba(99, 102, 241, 0.20)", fg: "#818cf8" },
  { bg: "rgba(244, 63, 94, 0.20)", fg: "#fb7185" },
  { bg: "rgba(14, 165, 233, 0.20)", fg: "#38bdf8" },
];

const LIGHT_PALETTE: ReadonlyArray<{ readonly bg: string; readonly fg: string }> = [
  { bg: "rgba(37, 99, 235, 0.12)", fg: "#1d4ed8" },
  { bg: "rgba(5, 150, 105, 0.12)", fg: "#047857" },
  { bg: "rgba(234, 88, 12, 0.12)", fg: "#c2410c" },
  { bg: "rgba(147, 51, 234, 0.12)", fg: "#7e22ce" },
  { bg: "rgba(219, 39, 119, 0.12)", fg: "#be185d" },
  { bg: "rgba(13, 148, 136, 0.12)", fg: "#0f766e" },
  { bg: "rgba(217, 119, 6, 0.12)", fg: "#b45309" },
  { bg: "rgba(79, 70, 229, 0.12)", fg: "#4338ca" },
  { bg: "rgba(225, 29, 72, 0.12)", fg: "#be123c" },
  { bg: "rgba(2, 132, 199, 0.12)", fg: "#0369a1" },
];

function hashHost(host: string): number {
  let hash = 2166136261;
  for (let i = 0; i < host.length; i++) {
    hash ^= host.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function siteLabel(url: string, title: string): string {
  const trimmed = title.trim();
  if (trimmed.length > 0) return trimmed;
  return displayHost(url);
}

export function formatAddressHost(url: string): string {
  if (!url) return "";
  return displayHost(url);
}

export function isSecureUrl(url: string): boolean {
  return url.startsWith("https://");
}

export function looksLikeDirectUrl(query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^localhost(:\d+)?(\/|$)/i.test(trimmed)) return true;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed);
}

export function siteAccent(url: string, isDark: boolean): SiteAccent {
  const host = displayHost(url);
  const palette = isDark ? DARK_PALETTE : LIGHT_PALETTE;
  const pair = palette[hashHost(host) % palette.length]!;
  const letter = (host.replace(/^[^a-zA-Z0-9]+/, "").charAt(0) || "•").toUpperCase();
  const faviconUrl =
    host.includes(".") && !host.startsWith("localhost")
      ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`
      : null;
  return { ...pair, letter, host, faviconUrl };
}

export interface SuggestedSite {
  readonly url: string;
  readonly title: string;
}

export const SUGGESTED_SITES: ReadonlyArray<SuggestedSite> = [
  { url: "https://github.com", title: "GitHub" },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- site brand name
  { url: "https://news.ycombinator.com", title: "Hacker News" },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- site brand name
  { url: "https://developer.mozilla.org", title: "MDN Docs" },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- site brand name
  { url: "https://en.wikipedia.org", title: "Wikipedia" },
];

export type HistoryGroupKey = "today" | "yesterday" | "earlier";

export interface HistoryDayGroup {
  readonly key: HistoryGroupKey;
  readonly entries: ReadonlyArray<BrowserHistoryEntry>;
}

export function groupHistoryByDay(
  entries: ReadonlyArray<BrowserHistoryEntry>,
  now: number,
): ReadonlyArray<HistoryDayGroup> {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const yesterdayMs = todayMs - 86_400_000;

  const today: BrowserHistoryEntry[] = [];
  const yesterday: BrowserHistoryEntry[] = [];
  const earlier: BrowserHistoryEntry[] = [];

  for (const entry of entries) {
    if (entry.lastVisitedAt >= todayMs) today.push(entry);
    else if (entry.lastVisitedAt >= yesterdayMs) yesterday.push(entry);
    else earlier.push(entry);
  }

  const result: HistoryDayGroup[] = [];
  if (today.length > 0) result.push({ key: "today", entries: today });
  if (yesterday.length > 0) result.push({ key: "yesterday", entries: yesterday });
  if (earlier.length > 0) result.push({ key: "earlier", entries: earlier });
  return result;
}
