import { test } from "node:test";
import assert from "node:assert/strict";
import { ClipsCompanion } from "./index.ts";

test("opens the companion with the fixed deep link and propagates failure", async () => {
  const calls: string[] = [];
  await new ClipsCompanion({
    openExternal: async (url) => {
      calls.push(url);
    },
  }).open();
  assert.deepEqual(calls, ["clips://open"]);
  await assert.rejects(
    new ClipsCompanion({
      openExternal: async () => {
        throw new Error("unavailable");
      },
    }).open(),
    /unavailable/,
  );
});
