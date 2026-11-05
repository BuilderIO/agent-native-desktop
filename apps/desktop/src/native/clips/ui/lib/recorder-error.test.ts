import { describe, expect, it } from "vite-plus/test";
import { recorderError } from "./recorder-error.ts";
describe("recorder error copy", () => {
  it("shows recovery copy without reflecting an IPC exception or backend trace", () => {
    expect(
      recorderError(
        "Error invoking remote method 'desktop:clips-recorder': Error: Screen recording permission required FAKE_BACKEND_TRACE",
      ),
    ).toEqual({
      kind: "recording",
      message:
        "Grant Screen Recording permission in macOS Settings, then restart Clips and try again.",
      panes: ["screen"],
    });
    expect(recorderError("Error invoking remote method: FAKE_BACKEND_TRACE")).toEqual({
      kind: "recording",
      message: "Something went wrong while preparing the recorder. Try again.",
      panes: [],
    });
    expect(recorderError("Microphone permission denied").panes).toEqual(["microphone"]);
    expect(recorderError("Camera permission denied").panes).toEqual(["camera"]);
  });

  it("keeps the engine's own plain sentence and collapses technical detail", () => {
    // Source renders the raw recError for an unrecognised message (app.tsx 5514).
    expect(
      recorderError("The recording was empty. Choose a capture source and try again."),
    ).toEqual({
      kind: "recording",
      message: "The recording was empty. Choose a capture source and try again.",
      panes: [],
    });
    expect(recorderError("boom at /Users/someone/x.ts:3:1").message).toBe(
      "Something went wrong while preparing the recorder. Try again.",
    );
  });

  it("routes a storage-setup denial to the storage banner copy", () => {
    // Source isStorageSetupFailureMessage (lib/recording-request.ts:30) + STORAGE_SETUP_HELP_TEXT.
    const copy = recorderError('{"error":"No video storage configured"}');
    expect(copy.kind).toBe("storage");
    expect(copy.panes).toEqual([]);
    expect(copy.message).toContain("Clips is 100% free and open source");
  });

  it("uses the source's speech-recognition banner for a speech permission failure", () => {
    // Current Clips app MACOS_SPEECH_PERMISSION_MESSAGE (lib/permissions.ts) with panes
    // ["speech", "microphone"] and kind "speech" (app.tsx 5503-5506).
    expect(recorderError("Speech recognition permission required")).toEqual({
      kind: "speech",
      message:
        "Grant Speech Recognition and Microphone access, then try again. If you just changed access, restart Clips before retrying.",
      panes: ["speech", "microphone"],
    });
  });
});
