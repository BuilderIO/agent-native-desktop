import { describe, expect, it } from "vite-plus/test";
import {
  agentNativeNaming,
  desktopRecorderError,
  isScreenOnlyPermissionFailure,
  desktopUpdateRestartMessage,
  isPermissionFailure,
  recorderError,
  recordingPermissionPanes,
} from "./recorder-error.ts";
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

  it("routes a signed-out start to the source's session-expired banner", () => {
    // Source app.tsx 5509 + SessionExpiredBanner (5714): a start reporting RECORDING_SESSION_EXPIRED
    // shows "Session expired / Sign in again to start recording." rather than raw text.
    expect(recorderError("Sign into Clips before starting a recording")).toEqual({
      kind: "session-expired",
      message: "Sign in again to start recording.",
      panes: [],
    });
  });

  it("routes a failed auth check to the source's server-unavailable banner", () => {
    // Source app.tsx 5511 + ServerUnavailableBanner (5741): RECORDING_SERVER_UNAVAILABLE shows its
    // own retry banner; the port's auth-check failure is the same condition.
    expect(recorderError("Could not verify sign-in. Please try again.")).toEqual({
      kind: "server-unavailable",
      message: "Check your connection, then try starting the recording again.",
      panes: [],
    });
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

// Source app.tsx:5592-5602 permissionPanesForRecording: the recording-permission banner's
// buttons come from the capture config, so a screen failure with the mic on also offers
// Microphone and Speech, and camera mode never offers Screen.
describe("recording permission banner panes", () => {
  it("mirrors the source's permissionPanesForRecording", () => {
    expect(recordingPermissionPanes("screen", false, false)).toEqual(["screen"]);
    expect(recordingPermissionPanes("screen", true, true)).toEqual([
      "screen",
      "microphone",
      "speech",
    ]);
    expect(recordingPermissionPanes("screen-camera", true, true)).toEqual([
      "screen",
      "microphone",
      "speech",
      "camera",
    ]);
    expect(recordingPermissionPanes("camera", true, false)).toEqual(["camera"]);
    // Camera mode with the camera off has no pane button at all; the source still shows the
    // banner (title + Try again), which is why the render no longer gates on panes.length.
    expect(recordingPermissionPanes("camera", false, false)).toEqual([]);
  });

  // Source app.tsx:5513-5522 gives a screen-only denial the Screen button alone. The desktop host's message for that
  // condition is "Screen recording permission required: ...", so it must not offer microphone and speech panes.
  it("treats a screen-recording-only denial as its own case", () => {
    expect(
      isScreenOnlyPermissionFailure(
        "Screen recording permission required: open System Settings > Privacy & Security > Screen & System Audio Recording and enable Agent-Native, then reopen the recorder.",
      ),
    ).toBe(true);
    expect(isScreenOnlyPermissionFailure("Microphone permission denied")).toBe(false);
    expect(isScreenOnlyPermissionFailure("Camera and screen recording permission required")).toBe(
      false,
    );
  });

  it("recognises a capture-permission message", () => {
    expect(isPermissionFailure("Screen recording permission required")).toBe(true);
    expect(isPermissionFailure("Microphone permission denied")).toBe(true);
    expect(isPermissionFailure("The recording was empty. Choose a capture source.")).toBe(false);
  });
});

// The desktop host is Agent-Native, so recovery copy must never name the standalone product:
// macOS Settings lists the bundle (Agent-Native) and a restart restarts that app. Only the
// product name changes; the rest of each source sentence is untouched.
describe("desktop recovery copy names the host app", () => {
  const productNameHits = (text: string) => text.match(/\bClips\b/g) ?? [];
  const everyRecoveryMessage = [
    desktopRecorderError("Screen recording permission required").message,
    desktopRecorderError("Speech recognition permission required").message,
    desktopRecorderError("Microphone permission denied").message,
    desktopRecorderError("Camera permission denied").message,
    desktopRecorderError('{"error":"No video storage configured"}').message,
    desktopUpdateRestartMessage,
  ];

  it("never leaves the standalone product name in a recovery sentence", () => {
    for (const message of everyRecoveryMessage) expect(productNameHits(message)).toEqual([]);
  });

  it("keeps each source sentence around the replaced name", () => {
    expect(desktopRecorderError("Speech recognition permission required").message).toBe(
      "Grant Speech Recognition and Microphone access, then try again. If you just changed access, restart Agent-Native before retrying.",
    );
    expect(desktopRecorderError("Microphone permission denied").message).toBe(
      "Grant the required macOS permissions below, then try again. If you just changed access, restart Agent-Native before retrying.",
    );
    expect(desktopUpdateRestartMessage).toBe(
      "An update was downloaded and needs a restart to finish installing. Restart Agent-Native, then record again.",
    );
    // The storage sentence keeps its content noun ("your clips") and only renames the product.
    expect(desktopRecorderError("No video storage configured").message).toBe(
      "Agent-Native is 100% free and open source, so you need to hook up a way to store your clips. Connect storage with Builder.io for free-tier storage and AI, or use S3-compatible object storage and your own LLM keys.",
    );
  });

  it("leaves the source-exact mapping alone", () => {
    // recorderError stays the source's own wording; the desktop adapter is where naming happens.
    expect(recorderError("Speech recognition permission required").message).toContain(
      "restart Clips",
    );
    expect(agentNativeNaming("no product name here")).toBe("no product name here");
  });
});
