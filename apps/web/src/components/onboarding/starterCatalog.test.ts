import { expect, it } from "vite-plus/test";

import { STARTER_MODS } from "./starterCatalog";

it("ships Priority Inbox and Team Chat Priority Feed in the starter catalog", () => {
  expect(STARTER_MODS.map(({ id }) => id)).toEqual(
    expect.arrayContaining(["mail-priority-inbox", "slack-priority-feed"]),
  );
});
