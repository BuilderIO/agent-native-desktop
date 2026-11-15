import { describe, expect, it } from "vite-plus/test";
import { createRecordingFailureNotifier } from "./RecordingFailureNotification.ts";

const make = () => {
  const sent: { title: string; body: string }[] = [];
  return {
    sent,
    notify: createRecordingFailureNotifier({
      supported: () => true,
      send: (value) => sent.push(value),
    }),
  };
};

describe("recording failure notifications", () => {
  it("posts the source's copy once per id and suppresses while the recorder is on screen", () => {
    const { sent, notify } = make();
    expect(notify({ kind: "upload", id: "recording:1", localCopyVerified: false })).toEqual({
      status: "submitted",
    });
    expect(sent).toEqual([
      { title: "Clip couldn’t upload", body: "Open Clips to review recovery options." },
    ]);
    expect(notify({ kind: "upload", id: "recording:1", localCopyVerified: false })).toEqual({
      status: "duplicate",
    });
    expect(sent).toHaveLength(1);
    expect(
      notify({ kind: "start", id: "start:2", localCopyVerified: false, visible: true }),
    ).toEqual({ status: "suppressed" });
    expect(sent).toHaveLength(1);
  });

  it("rejects an invalid request and reports a denied notification permission", () => {
    const { notify } = make();
    expect(notify({ kind: "start", id: "  ", localCopyVerified: false })).toEqual({
      status: "failed",
      reason: "invalid-request",
    });
    const denied = createRecordingFailureNotifier({ supported: () => false, send: () => {} });
    expect(denied({ kind: "save", id: "save:1", localCopyVerified: false })).toEqual({
      status: "denied",
    });
  });
});
