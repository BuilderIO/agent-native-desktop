import { expect, it } from "vite-plus/test";

import { STARTER_MODS } from "../onboarding/starterCatalog";
import { hiddenFromStore, modHiddenFromStore } from "./storeHidden";

it("hides Team Chat but no other workspace app", () => {
  expect(hiddenFromStore("slack-2")).toBe(true);
  expect(["mail-2", "content-2", "calendar-2", "merge-2", undefined].some(hiddenFromStore)).toBe(
    false,
  );
});

it("hides only mods whose every target is hidden, keeping shared siblings", () => {
  const hidden = STARTER_MODS.filter(modHiddenFromStore).map((mod) => mod.id);
  expect(hidden.toSorted()).toEqual(["slack-new-replies", "slack-priority-feed"]);
  // Assistant Mentions applies to Docs and Team Chat, so Docs keeps it.
  expect(STARTER_MODS.some((mod) => mod.id === "local-assistant-mentions")).toBe(true);
});
