import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { readMeetingAppIcon } from "./app-icon.ts";

NodeTest.test("running app PNG returned without persisting an asset", async () => {
  NodeAssert.equal(
    await readMeetingAppIcon("call", "darwin", async (key) => {
      NodeAssert.equal(key, "call");
      return "AAAA";
    }),
    "data:image/png;base64,AAAA",
  );
});
NodeTest.test("missing app, failed lookup and invalid results fall back", async () => {
  for (const result of ["", "https://invalid.example/icon", "<svg/>", "A".repeat(512 * 1024 + 1)])
    NodeAssert.equal(await readMeetingAppIcon("call", "darwin", async () => result), undefined);
  NodeAssert.equal(
    await readMeetingAppIcon("call", "darwin", async () => {
      throw new Error("unavailable");
    }),
    undefined,
  );
});
NodeTest.test("non-Mac and invalid app identities never execute a lookup", async () => {
  let reads = 0;
  const read = async () => {
    reads++;
    return "AAAA";
  };
  for (const key of ["", "bad key", "../app", "call\nextra"])
    NodeAssert.equal(await readMeetingAppIcon(key, "darwin", read), undefined);
  NodeAssert.equal(await readMeetingAppIcon("call", "linux", read), undefined);
  NodeAssert.equal(reads, 0);
});
