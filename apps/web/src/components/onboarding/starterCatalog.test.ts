import { expect, it } from "vite-plus/test";

import { STARTER_MODS } from "./starterCatalog";

it("ships Priority Inbox and Team Chat Priority Feed in the starter catalog", () => {
  expect(STARTER_MODS.map(({ id }) => id)).toEqual(
    expect.arrayContaining(["mail-priority-inbox", "slack-priority-feed"]),
  );
});

it("lists Unanswered questions and Review draft tray as opt-in setups routed to their own app", async () => {
  const { DISPATCH_STARTER_SETUP_APPS } = await import("@agent-native/shell");
  for (const [id, app] of [
    ["mail-unanswered-questions", "mail-2"],
    ["merge-review-draft-tray", "merge-2"],
  ] as const) {
    const mod = STARTER_MODS.find((entry) => entry.id === id);
    expect(mod).toMatchObject({ appCatalogId: app, kind: "ui", requiresCatalog: true });
    expect(mod?.defaultEnabled).toBeFalsy();
    expect(mod?.defaultSelected).toBeFalsy();
    expect(DISPATCH_STARTER_SETUP_APPS[id]).toEqual([app]);
  }
});
