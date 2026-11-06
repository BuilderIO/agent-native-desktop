// Source app.tsx:523-537 keeps the recorder's last capture setup in local storage and restores it on every
// open: MODE_KEY "clips:last-mode" (default "screen-camera") and CAM_ON_KEY "clips:camera-on" (default
// true), with shared/recorder-setup keeping the two consistent. The port opened on "screen" every time and
// forgot the person's choice, so a returning user always landed back on the screen-only setup.
export const CAPTURE_MODE_KEY = "clips:last-mode";
export const CAPTURE_CAMERA_KEY = "clips:camera-on";
export const CAPTURE_MIC_KEY = "clips:mic-on";
export const CAPTURE_SYSTEM_AUDIO_KEY = "clips:system-audio";

export type CaptureMode = "screen" | "screen-camera" | "camera";

export interface CaptureSetup {
  mode: CaptureMode;
  cameraOn: boolean;
  micOn: boolean;
  systemAudio: boolean;
}

/** Source shared/recorder-setup `normalizeRecorderSetup`: a camera mode only survives with the camera on. */
export function normalizeCaptureSetup(
  mode: string | null,
  cameraOn: boolean,
  micOn = true,
  systemAudio = true,
): CaptureSetup {
  const camera = (mode === "screen-camera" || mode === "camera") && cameraOn;
  return { cameraOn: camera, micOn, mode: camera ? (mode as CaptureMode) : "screen", systemAudio };
}

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem">;

export function loadCaptureSetup(storage: Reader | undefined): CaptureSetup {
  if (!storage) return normalizeCaptureSetup("screen-camera", true);
  try {
    // Source loadString(MODE_KEY, "screen-camera") / loadBool(CAM_ON_KEY, true).
    const mode = storage.getItem(CAPTURE_MODE_KEY) ?? "screen-camera";
    return normalizeCaptureSetup(
      mode,
      storage.getItem(CAPTURE_CAMERA_KEY) !== "false",
      storage.getItem(CAPTURE_MIC_KEY) !== "false",
      storage.getItem(CAPTURE_SYSTEM_AUDIO_KEY) !== "false",
    );
  } catch {
    return normalizeCaptureSetup("screen-camera", true);
  }
}

export function saveCaptureSetup(storage: Writer | undefined, setup: CaptureSetup): void {
  if (!storage) return;
  try {
    storage.setItem(CAPTURE_MODE_KEY, setup.mode);
    storage.setItem(CAPTURE_CAMERA_KEY, String(setup.cameraOn));
    storage.setItem(CAPTURE_MIC_KEY, String(setup.micOn));
    storage.setItem(CAPTURE_SYSTEM_AUDIO_KEY, String(setup.systemAudio));
  } catch {
    // A blocked storage write must not break the recorder; the next open falls back to the defaults.
  }
}
