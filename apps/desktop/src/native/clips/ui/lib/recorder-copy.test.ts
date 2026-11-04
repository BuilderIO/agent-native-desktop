import { describe, expect, it } from "vite-plus/test";
import {
  recorderRecordingInFlight,
  recorderStartLabel,
  recorderStartPending,
} from "./recorder-copy.ts";

// Expected copy from the current Clips app's startButtonLabel
// (templates/clips/desktop/src/app.tsx ~4843): camera mode "Start camera recording",
// cloud mode "Start recording", local mode "Start local recording".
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
    expect(recorderStartLabel("Preparing…", "camera", true)).toBe("Start camera recording");
    expect(recorderStartLabel("Preparing…", "screen", true)).toBe("Start recording");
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
});
