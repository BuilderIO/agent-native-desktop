import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { ClipsCompanion } from "./index.ts";

NodeTest.test("opens the companion with the fixed deep link and propagates failure", async () => {
  const calls: string[] = [];
  await new ClipsCompanion({
    openExternal: async (url) => {
      calls.push(url);
    },
  }).open();
  NodeAssert.deepEqual(calls, ["clips://open"]);
  await NodeAssert.rejects(
    new ClipsCompanion({
      openExternal: async () => {
        throw new Error("unavailable");
      },
    }).open(),
    /unavailable/,
  );
});
