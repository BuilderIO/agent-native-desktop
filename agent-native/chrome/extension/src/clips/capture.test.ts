import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { captureTabStream } from "./capture.ts";

NodeTest.test("consumes only the provided exact-tab stream ID", async () => {
  let received: unknown;
  const stream = {} as MediaStream;
  const media = {
    getUserMedia: async (constraints: unknown) => {
      received = constraints;
      return stream;
    },
  };
  NodeAssert.equal(await captureTabStream("opaque-id", media), stream);
  NodeAssert.deepEqual(received, {
    audio: false,
    video: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: "opaque-id" } },
  });
  NodeAssert.throws(() => captureTabStream("", media), /did not provide/);
});
