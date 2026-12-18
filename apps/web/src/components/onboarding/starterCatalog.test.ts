import { expect, it } from "vite-plus/test";

import { m } from "~/i18n/messages";
import { MOD_COMPATIBILITY, STARTER_MODS } from "./starterCatalog";

it("lists Priority Inbox and Team Chat Priority Feed for built-in apps", () => {
  expect(m(MOD_COMPATIBILITY)).toBe("Built-in Agent-Native apps");
  expect(STARTER_MODS.map(({ id }) => id)).toEqual(
    expect.arrayContaining(["mail-priority-inbox", "slack-priority-feed"]),
  );
});

it.each([
  ["merge-review-draft-tray", "merge-2"],
  ["mail-unanswered-questions", "mail-2"],
  ["calendar-conflict-preview", "calendar-2"],
  ["slack-new-replies", "slack-2"],
  ["content-promise-checklist", "content-2"],
] as const)("lists %s as an opt-in setup routed to %s", async (id, app) => {
  const { DISPATCH_STARTER_SETUP_APPS } = await import("@agent-native/shell");
  const mod = STARTER_MODS.find((entry) => entry.id === id);
  expect(mod).toMatchObject({ appCatalogId: app, kind: "ui", requiresCatalog: true });
  expect(mod?.defaultEnabled).toBeFalsy();
  expect(mod?.defaultSelected).toBeFalsy();
  expect(DISPATCH_STARTER_SETUP_APPS[id]).toEqual([app]);
});

it.each([
  ["clips", "clips-copy-chapters", "clips-loop-selection"],
  ["design", "design-stress-text", "design-check-tap-zones"],
])("delivers independent guest settings to %s", async (app, a, b) => {
  const { activeStarterModsByApp, changeModStatus, discoverMods, storeStarterMods } =
    await import("../mods/modState");
  expect(discoverMods(app, storeStarterMods).map((mod) => mod.id)).toEqual([a, b]);
  const empty = { enabledStarterMods: [], pausedStarterMods: [] };
  const first = changeModStatus(empty, a, "installed");
  const both = changeModStatus(first, b, "installed");
  const second = changeModStatus(both, a, "paused");
  const removed = changeModStatus(changeModStatus(second, a, "available"), b, "available");
  expect(
    [empty, first, both, second, removed].map((state) => activeStarterModsByApp(state)[app]),
  ).toEqual([[], [a], [a, b], [b], []]);
});
