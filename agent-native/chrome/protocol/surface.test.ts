import { inventoryAppKey } from "./inventory.ts";
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { parseInventory } from "./bridge.ts";
const context = {
  authority: "https://workspace.example",
  workspace: "qa",
  accountEpoch: "epoch",
  revocation: 1,
};
NodeTest.test(
  "only declaring first-party surfaces appear and undeclared privileges reject the push",
  () => {
    const ordinary = { id: "ordinary", name: "Ordinary", firstParty: true };
    const surface = {
      id: "clips",
      name: "Clips",
      firstParty: true,
      chromeSurface: { path: "/clips", capabilities: ["clipboard-write"] },
    };
    const parsed = parseInventory({ context, apps: [ordinary, surface] }, context);
    NodeAssert.deepEqual(
      parsed?.apps.map((app) => app.id),
      ["clips"],
    );
    NodeAssert.equal(
      parseInventory(
        {
          context,
          apps: [{ ...surface, chromeSurface: { path: "/clips", capabilities: ["camera"] } }],
        },
        context,
      ),
      null,
    );
    for (const path of [
      "https://elsewhere.example/",
      "/../outside",
      "//elsewhere.example/",
      "/%2e%2e/outside",
      "javascript:alert(1)",
    ])
      NodeAssert.equal(
        parseInventory(
          { context, apps: [{ ...surface, chromeSurface: { path, capabilities: [] } }] },
          context,
        ),
        null,
      );
  },
);

NodeTest.test("app identities include workspace and connection", () => {
  NodeAssert.notEqual(
    inventoryAppKey(context, "same"),
    inventoryAppKey({ ...context, workspace: "other" }, "same"),
  );
});
