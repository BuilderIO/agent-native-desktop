import { expect, it } from "vite-plus/test";

import { STARTER_MODS } from "./starterCatalog";

it("ships Priority Inbox and Team Chat Priority Feed in the starter catalog", () => {
  expect(STARTER_MODS.map(({ id }) => id)).toEqual(
    expect.arrayContaining(["mail-priority-inbox", "slack-priority-feed"]),
  );
});

it("lists Review draft tray as an opt-in setup routed to Merge", async () => {
  const { DISPATCH_STARTER_SETUP_APPS } = await import("@agent-native/shell");
  const [id, app] = ["merge-review-draft-tray", "merge-2"] as const;
  const mod = STARTER_MODS.find((entry) => entry.id === id);
  expect(mod).toMatchObject({ appCatalogId: app, kind: "ui", requiresCatalog: true });
  expect(mod?.defaultEnabled).toBeFalsy();
  expect(mod?.defaultSelected).toBeFalsy();
  expect(DISPATCH_STARTER_SETUP_APPS[id]).toEqual([app]);
});
