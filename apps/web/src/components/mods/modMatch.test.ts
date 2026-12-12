import { describe, expect, it, vi } from "vite-plus/test";

import { STARTER_MODS, type StarterModOption } from "../onboarding/starterCatalog";
import { MOD_MATCH_THRESHOLD, matchMods, scoreMods } from "./modMatch";

vi.mock("../onboarding/starterCatalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../onboarding/starterCatalog")>()),
  STARTER_MODS: (await import("./catalog.test-fixtures")).FIXTURE_MODS,
}));

const available = (_mod: StarterModOption) => true;
const ids = (prompt: string, isAvailable = available) =>
  matchMods(prompt, isAvailable).map((match) => match.mod.id);

describe("matchMods", () => {
  it("offers Editorial SEO for an explicit Docs request", () => {
    expect(ids("enable Editorial SEO Suite in Docs")).toEqual(["docs-editorial-seo"]);
  });

  it("offers the board and undo by name in chat", () => {
    expect(ids("enable 3-Lane Triage Board in Mail")).toEqual(["mail-triage-lanes"]);
    expect(ids("enable Undo One Change in Docs")).toEqual(["content-undo-one-change"]);
  });

  it.each([
    "make my inbox show unread counts per split",
    "make the email list show sender avatars",
    "add focus mode to the editor",
    "make the calendar dark mode",
    // Not change requests: questions, code work, and long runbooks.
    "what's on my calendar tomorrow",
    "add focus blocks to `apps/web/src/Calendar.tsx`",
    `protect focus time on my calendar ${"and then do more work ".repeat(15)}`,
  ])("stays quiet for %j", (prompt) => {
    expect(ids(prompt)).toEqual([]);
  });

  it("keeps positives and near misses on opposite sides of the threshold", () => {
    const top = (prompt: string) => scoreMods(prompt)[0]?.score ?? 0;
    expect(top("enable Editorial SEO Suite in Docs")).toBeGreaterThan(MOD_MATCH_THRESHOLD + 0.05);
    expect(top("make my inbox show unread counts per split")).toBeLessThan(
      MOD_MATCH_THRESHOLD - 0.2,
    );
  });

  it("skips installed mods, and a catalog change gets a fresh index", () => {
    expect(ids("enable Editorial SEO Suite in Docs", () => false)).toEqual([]);
    const renamed = STARTER_MODS.map((mod) => ({
      ...mod,
      title: "Quote Collector",
      tagline: "Keep quotes.",
    }));
    expect(matchMods("enable Editorial SEO Suite in Docs", available, renamed)).toEqual([]);
  });
});
