import { describe, expect, it } from "vite-plus/test";
import { recorderError } from "./recorder-error.ts";
describe("recorder error copy", () => {
  it("shows recovery copy without reflecting an IPC exception or backend trace", () => {
    expect(
      recorderError(
        "Error invoking remote method 'desktop:clips-recorder': Error: Screen recording permission required FAKE_BACKEND_TRACE",
      ),
    ).toEqual({
      message:
        "Grant Screen Recording permission in macOS Settings, then restart Clips and try again.",
      panes: ["screen"],
    });
    expect(recorderError("Error invoking remote method: FAKE_BACKEND_TRACE")).toEqual({
      message: "Something went wrong while preparing the recorder. Try again.",
      panes: [],
    });
    expect(recorderError("Microphone permission denied").panes).toEqual(["microphone"]);
    expect(recorderError("Camera permission denied").panes).toEqual(["camera"]);
  });
});
