import { describe, expect, it } from "vite-plus/test";
import { recorderStartLabel } from "./recorder-copy.ts";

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
});
