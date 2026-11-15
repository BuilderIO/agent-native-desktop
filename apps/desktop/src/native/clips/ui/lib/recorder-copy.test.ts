import { describe, expect, it } from "vite-plus/test";
import {
  recorderFinalizing,
  recorderReadinessPending,
  recorderRecordingInFlight,
  recorderStartLabel,
  recorderStartPending,
} from "./recorder-copy.ts";

// Expected copy from the current Clips app's startButtonLabel
// (templates/clips/desktop/src/app.tsx ~4843): camera mode "Start camera recording",
// cloud mode "Start recording", local mode "Start local recording", and while a stop
// finalizes desktopRecoveryCopy.finishing ("Finishing last recording…").
describe("recorder start button copy", () => {
  it("reads Start camera recording only in camera mode", () => {
    expect(recorderStartLabel("Start Recording", "camera")).toBe("Start camera recording");
    expect(recorderStartLabel("Start Recording", "screen")).toBe("Start recording");
    expect(recorderStartLabel("Start Recording", "screen-camera")).toBe("Start recording");
  });

  it("passes through the engine's transient labels unchanged", () => {
    expect(recorderStartLabel("Preparing…", "camera")).toBe("Preparing…");
    expect(recorderStartLabel("Uploading…", "screen")).toBe("Uploading…");
  });

  it("keeps the mode label while a recording start is pending", () => {
    // Source keeps startButtonLabel unchanged while recordingStartPending and shows the
    // shimmer instead of the engine's "Preparing…" text.
    expect(recorderStartLabel("Preparing…", "camera", "preparing")).toBe("Start camera recording");
    expect(recorderStartLabel("Preparing…", "screen", "countdown")).toBe("Start recording");
  });

  it("reads Start local recording when local recording mode is on", () => {
    // app.tsx ~4843: localRecordingMode !== "off" reads "Start local recording"; camera wins.
    expect(recorderStartLabel("Start Recording", "screen", "idle", "composed")).toBe(
      "Start local recording",
    );
    expect(recorderStartLabel("Start Recording", "screen", "idle", "separate")).toBe(
      "Start local recording",
    );
    expect(recorderStartLabel("Start Recording", "screen", "idle", "off")).toBe("Start recording");
    expect(recorderStartLabel("Start Recording", "camera", "idle", "composed")).toBe(
      "Start camera recording",
    );
  });

  it("shows the finishing label while a stop finalizes", () => {
    expect(recorderStartLabel("Start Recording", "screen", "stopping")).toBe(
      "Finishing last recording…",
    );
    expect(recorderStartLabel("Recording…", "camera", "stopping")).toBe(
      "Finishing last recording…",
    );
  });
});

// Source recordingReadinessPending (app.tsx 4857): the popover start button waits for a
// signed-in account only while local recording mode is off.
describe("recorder start readiness", () => {
  it("waits for sign-in when the source records to the cloud", () => {
    expect(recorderReadinessPending("off", false)).toBe(true);
    expect(recorderReadinessPending("off", true)).toBe(false);
  });

  it("never waits for sign-in in local recording mode", () => {
    expect(recorderReadinessPending("composed", false)).toBe(false);
    expect(recorderReadinessPending("separate", false)).toBe(false);
  });
});

describe("recorder engine phase", () => {
  it("flags the phases the source calls recordingStartPending", () => {
    for (const phase of ["preparing", "countdown", "region"])
      expect(recorderStartPending(phase)).toBe(true);
    for (const phase of ["idle", "recording", "paused", "stopping", "uploading", "failed"])
      expect(recorderStartPending(phase)).toBe(false);
  });

  it("flags the phases the source calls recordingInFlight", () => {
    for (const phase of ["preparing", "countdown", "region", "recording", "paused", "stopping"])
      expect(recorderRecordingInFlight(phase)).toBe(true);
    for (const phase of ["idle", "uploading", "failed", "refused"])
      expect(recorderRecordingInFlight(phase)).toBe(false);
  });

  it("flags only the stop-finalizing phase", () => {
    expect(recorderFinalizing("stopping")).toBe(true);
    for (const phase of ["idle", "preparing", "countdown", "recording", "paused", "uploading"])
      expect(recorderFinalizing(phase)).toBe(false);
  });
});
