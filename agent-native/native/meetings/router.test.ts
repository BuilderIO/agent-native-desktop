import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createMeetingCaptureRouter } from "./router.ts";
import type { CaptureHelperHost } from "./host.ts";

NodeTest.test(
  "meeting audio source choice reaches the helper and stays fixed for this recording",
  async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const host = {
      async request(method: string, params: Record<string, unknown>, valid: () => void) {
        valid();
        calls.push({ method, params });
        return { handles: { microphone: "/fixture/microphone" }, captureStartedAtUnixMs: 123456 };
      },
    } as unknown as CaptureHelperHost;
    const sources = { systemAudio: false };
    const router = createMeetingCaptureRouter(host, "/fixture", sources);
    sources.systemAudio = true;
    await router.call({ id: "notes" }, "capture.audio@1", "start", {
      recordingId: "00000000-0000-4000-8000-000000000001",
    });
    NodeAssert.equal(calls[0]!.params.recordingId, "00000000-0000-4000-8000-000000000001");
    NodeAssert.equal(calls[0]!.params.captureSystem, false);
    NodeAssert.equal(calls[0]!.params.chunked, true);
    await NodeAssert.rejects(
      router.call({ id: "notes" }, "capture.audio@1", "start", { recordingId: "invalid" }),
    );
    NodeAssert.equal(calls.length, 1);
  },
);

NodeTest.test("returns the successful helper acknowledgement clock", async () => {
  const host = {
    async request() {
      return { handles: { microphone: "/fixture/microphone" }, captureStartedAtUnixMs: 123456 };
    },
  } as unknown as CaptureHelperHost;
  const router = createMeetingCaptureRouter(host, "/fixture", { systemAudio: false });
  NodeAssert.deepEqual(
    await router.call({ id: "notes" }, "capture.audio@1", "start", {
      recordingId: "00000000-0000-4000-8000-000000000002",
    }),
    { status: "ok", captureStartedAtUnixMs: 123456 },
  );
});

NodeTest.test(
  "legacy start replies stay clock-unknown and malformed known clocks are rejected",
  async () => {
    let response: unknown = { handles: { microphone: "/fixture/microphone" } };
    const host = {
      async request() {
        return response;
      },
    } as unknown as CaptureHelperHost;
    const router = createMeetingCaptureRouter(host, "/fixture", { systemAudio: false });
    const params = { recordingId: "00000000-0000-4000-8000-000000000003" };
    NodeAssert.deepEqual(await router.call({ id: "notes" }, "capture.audio@1", "start", params), {
      status: "ok",
    });
    for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "123"]) {
      response = { handles: {}, captureStartedAtUnixMs: invalid };
      await NodeAssert.rejects(
        router.call({ id: "notes" }, "capture.audio@1", "start", params),
        /Invalid capture helper start time/,
      );
    }
  },
);

NodeTest.test("passes the call microphone target for microphone-only recording", async () => {
  const target = { bundleId: "com.google.chrome", pid: 123 };
  const host = {
    async request(method: string, params: Record<string, unknown>) {
      NodeAssert.equal(method, "capture.audio.start");
      NodeAssert.equal(params.captureSystem, false);
      NodeAssert.deepEqual(params.microphoneTarget, target);
      NodeAssert.equal(params.speakerTarget, undefined);
      return { handles: { microphone: "/fixture/microphone" } };
    },
  } as unknown as CaptureHelperHost;
  const router = createMeetingCaptureRouter(
    host,
    "/fixture",
    { systemAudio: false },
    undefined,
    target,
  );
  await router.call({ id: "notes" }, "capture.audio@1", "start", {
    recordingId: "00000000-0000-4000-8000-000000000004",
  });
});
