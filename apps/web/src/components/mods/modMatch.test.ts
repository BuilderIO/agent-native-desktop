import { describe, expect, it } from "vite-plus/test";

import { STARTER_MODS, type StarterModOption } from "../onboarding/starterCatalog";
import { MOD_MATCH_THRESHOLD, matchMods, scoreMods } from "./modMatch";

const available = (_mod: StarterModOption) => true;
const ids = (prompt: string, isAvailable = available) =>
  matchMods(prompt, isAvailable).map((match) => match.mod.id);

describe("matchMods", () => {
  it.each([
    ["add a focus-time button to calendar", ["calendar-focus-autopilot"]],
    ["protect deep work hours on my calendar", ["calendar-focus-blocks"]],
    ["put my VIP senders first in mail", ["mail-vip-senders"]],
    ["turn meeting action items into tasks automatically", ["meetings-to-tasks"]],
    ["add a brief before each meeting with recent emails and notes", ["calendar-meeting-briefs"]],
    ["open the inbox list on the left while I read an email", ["mail-split-pane"]],
    ["make compose open as a small popout at the bottom right", ["mail-compose-dock"]],
    ["let me save highlighted text to brain", ["brain-clips"]],
    ["bundle newsletters out of the way in mail", ["mail-priority-inbox"]],
  ])("offers one strong match for %j", (prompt, expected) => {
    expect(ids(prompt)).toEqual(expected);
  });

  it("offers a second chip only for a near tie", () => {
    expect(ids("prioritize urgent emails at the top of my inbox")).toEqual([
      "mail-priority-inbox",
      "mail-vip-senders",
    ]);
  });

  it.each([
    // Shares only "split" with the reading-pane mod: well under the threshold.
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
    expect(top("add a brief before each meeting with recent emails and notes")).toBeGreaterThan(
      MOD_MATCH_THRESHOLD + 0.05,
    );
    expect(top("make my inbox show unread counts per split")).toBeLessThan(
      MOD_MATCH_THRESHOLD - 0.2,
    );
  });

  it("skips installed mods, and a catalog change gets a fresh index", () => {
    expect(
      ids("add a focus-time button to calendar", (mod) => mod.id !== "calendar-focus-autopilot"),
    ).toEqual(["calendar-focus-blocks"]);
    const renamed = STARTER_MODS.map((mod) =>
      mod.id === "brain-clips"
        ? { ...mod, title: "Quote Collector", tagline: "Keep quotes." }
        : mod,
    );
    expect(matchMods("let me save highlighted text to brain", available, renamed)).toEqual([]);
  });
});
