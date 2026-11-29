import { describe, expect, it } from "vite-plus/test";

import {
  formatAddressHost,
  groupHistoryByDay,
  isSecureUrl,
  looksLikeDirectUrl,
  siteAccent,
  siteLabel,
} from "./siteIdentity";

describe("siteIdentity", () => {
  it("formats hosts, labels, security, and direct URL detection cleanly", () => {
    expect(formatAddressHost("https://www.github.com/BuilderIO/agent-native")).toBe("github.com");
    expect(formatAddressHost("")).toBe("");
    expect(siteLabel("https://news.ycombinator.com", "")).toBe("news.ycombinator.com");
    expect(siteLabel("https://news.ycombinator.com", "Hacker News")).toBe("Hacker News");
    expect(isSecureUrl("https://example.com")).toBe(true);
    expect(isSecureUrl("http://example.com")).toBe(false);
    expect(looksLikeDirectUrl("github.com")).toBe(true);
    expect(looksLikeDirectUrl("https://example.com/path")).toBe(true);
    expect(looksLikeDirectUrl("localhost:3000")).toBe(true);
    expect(looksLikeDirectUrl("ios 26 safari design")).toBe(false);
  });

  it("derives deterministic site accents and favicon URLs", () => {
    const a = siteAccent("https://github.com/BuilderIO", true);
    const b = siteAccent("https://www.github.com/other", true);
    expect(a).toEqual(b);
    expect(a.letter).toBe("G");
    expect(a.faviconUrl).toContain("github.com");
    expect(siteAccent("http://localhost:3000", false).faviconUrl).toBeNull();
  });

  it("groups history into today, yesterday, and earlier buckets", () => {
    const now = new Date(2026, 10, 29, 15, 0, 0).getTime();
    const today = new Date(2026, 10, 29, 10, 0, 0).getTime();
    const yesterday = new Date(2026, 10, 28, 18, 0, 0).getTime();
    const earlier = new Date(2026, 10, 20, 9, 0, 0).getTime();
    const groups = groupHistoryByDay(
      [
        { url: "https://a.example/", title: "A", lastVisitedAt: today, visitCount: 1 },
        { url: "https://b.example/", title: "B", lastVisitedAt: yesterday, visitCount: 2 },
        { url: "https://c.example/", title: "C", lastVisitedAt: earlier, visitCount: 1 },
      ],
      now,
    );
    expect(groups.map((group) => group.key)).toEqual(["today", "yesterday", "earlier"]);
    expect(groups[0]?.entries).toHaveLength(1);
    expect(groups[1]?.entries).toHaveLength(1);
    expect(groups[2]?.entries).toHaveLength(1);
  });
});
