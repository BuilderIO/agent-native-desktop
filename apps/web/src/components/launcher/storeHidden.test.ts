import { expect, it } from "vite-plus/test";

import { STARTER_MODS } from "../onboarding/starterCatalog";
import { hiddenFromStore, modHiddenFromStore } from "./storeHidden";

it("hides Team Chat and Tasks but no other workspace app", () => {
  expect(["slack-2", "tasks-2"].every(hiddenFromStore)).toBe(true);
  expect(["mail-2", "content-2", "calendar-2", "merge-2", undefined].some(hiddenFromStore)).toBe(
    false,
  );
});

it("hides the mods of every app the Store does not list, keeping shared siblings", () => {
  const hidden = STARTER_MODS.filter(modHiddenFromStore).map((mod) => mod.id);
  expect(hidden.toSorted()).toEqual([
    "content-promise-checklist",
    "merge-review-draft-tray",
    "slack-new-replies",
    "slack-priority-feed",
    "tasks-meeting-follow-ups",
  ]);
  // Assistant Mentions applies to Docs and Team Chat, so Docs keeps it. A mod for a listed app stays, and so do the apps' own pages: only mods are filtered here.
  expect(
    STARTER_MODS.some((mod) => mod.appCatalogId === "mail-2" && !modHiddenFromStore(mod)),
  ).toBe(true);
  expect(STARTER_MODS.some((mod) => mod.id === "local-assistant-mentions")).toBe(true);
  expect(["merge-2", "content-2"].some(hiddenFromStore)).toBe(false);
});
