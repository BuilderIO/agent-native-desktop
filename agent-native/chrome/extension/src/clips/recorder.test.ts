import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { Recorder, requestRecordingAccess } from "./recorder.ts";

NodeTest.test(
  "permission requested only on first record and scripts persist across navigation",
  async () => {
    const calls: unknown[] = [];
    const api = {
      request: async (p: unknown) => {
        calls.push(p);
        return true;
      },
      register: async (s: unknown) => {
        calls.push(s);
      },
    };
    NodeAssert.equal(calls.length, 0);
    await requestRecordingAccess(api, ["https://example.com/*"], "clips/content.js");
    NodeAssert.deepEqual(calls[0], { origins: ["https://example.com/*"] });
    NodeAssert.deepEqual(calls[1], [
      {
        id: "clips-recorder",
        matches: ["https://example.com/*"],
        js: ["clips/content.js"],
        persistAcrossSessions: true,
        runAt: "document_start",
      },
    ]);
  },
);

NodeTest.test("record, stop and save once, retaining data if save fails", async () => {
  let fail = true;
  let releases = 0;
  const recorder = new Recorder({
    acquire: async () => async () => {
      releases++;
    },
    start: async () => ({ stop: async () => new Blob(["video"], { type: "video/webm" }) }),
    save: async (blob) => {
      if (fail) throw Error("offline");
      return blob.size;
    },
  });
  await recorder.start(1);
  await NodeAssert.rejects(recorder.start(1), /already/);
  await recorder.stop();
  await NodeAssert.rejects(recorder.save(), /offline/);
  fail = false;
  NodeAssert.equal(await recorder.save(), 5);
  NodeAssert.equal(releases, 1);
});

NodeTest.test("failed start releases exclusive lease", async () => {
  let released = false;
  const recorder = new Recorder({
    acquire: async () => async () => {
      released = true;
    },
    start: async () => {
      throw Error("capture denied");
    },
    save: async () => 0,
  });
  await NodeAssert.rejects(recorder.start(1), /capture denied/);
  NodeAssert.equal(released, true);
});

NodeTest.test("failed stop releases ownership and permits a fresh recording", async () => {
  let releases = 0;
  const recorder = new Recorder({
    acquire: async () => async () => {
      releases++;
    },
    start: async () => ({
      stop: async () => {
        throw new Error("No video was captured.");
      },
    }),
    save: async () => "",
  });
  await recorder.start(1);
  await NodeAssert.rejects(recorder.stop(), /No video/);
  await recorder.start(1);
  NodeAssert.equal(releases, 1);
});
