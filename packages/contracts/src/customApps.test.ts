import { expect, it } from "vite-plus/test";
import { PUBLIC_CUSTOM_APP_IDS, customAppUsesLabs } from "./customApps.ts";

// The server tests stand in their own public ids, so this pins the real registry.
it("forks design and clips from the public repo, and keeps mail-2 and calendar-2 on Labs", () => {
  expect([...PUBLIC_CUSTOM_APP_IDS].toSorted()).toEqual(["clips", "design"]);
  expect(customAppUsesLabs("design")).toBe(false);
  expect(customAppUsesLabs("clips")).toBe(false);
  expect(customAppUsesLabs("mail-2")).toBe(true);
  expect(customAppUsesLabs("calendar-2")).toBe(true);
});

it("keeps work already forked from Labs on Labs after its app graduates", () => {
  expect(customAppUsesLabs("design", {})).toBe(true);
  expect(customAppUsesLabs("design", { source: "labs" })).toBe(true);
  expect(customAppUsesLabs("design", { source: "public" })).toBe(false);
});
