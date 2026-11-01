import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { ClipsCompanion } from "./index.ts";

NodeTest.test("opens the fixed companion URL without requesting activation", async () => {
  const calls: unknown[][] = [];
  await new ClipsCompanion({
    openExternal: async (...args) => {
      calls.push(args);
    },
  }).open();
  NodeAssert.deepEqual(calls, [["clips://open", { activate: false }]]);
});
NodeTest.test("propagates a failed companion open", async () => {
  await NodeAssert.rejects(
    new ClipsCompanion({
      openExternal: async () => {
        throw new Error("unavailable");
      },
    }).open(),
    /unavailable/,
  );
});
