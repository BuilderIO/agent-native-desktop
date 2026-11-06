import { describe, expect, it } from "vite-plus/test";
import {
  CAPTURE_CAMERA_KEY,
  CAPTURE_MIC_KEY,
  CAPTURE_MODE_KEY,
  CAPTURE_SYSTEM_AUDIO_KEY,
  loadCaptureSetup,
  normalizeCaptureSetup,
  saveCaptureSetup,
} from "./capture-preferences.ts";

const storage = (values: Record<string, string>) => ({
  getItem: (key: string) => values[key] ?? null,
  setItem: () => {},
});
const defaults = { cameraOn: true, micOn: true, mode: "screen-camera", systemAudio: true } as const;

describe("capture preferences", () => {
  // Source app.tsx:1087-1103: a fresh account opens on screen+camera, camera on, mic on.
  it("defaults to the source's fresh-account setup", () => {
    expect(loadCaptureSetup(storage({}))).toEqual(defaults);
    expect(loadCaptureSetup(undefined)).toEqual(defaults);
  });

  it("restores the saved mode, camera and mic", () => {
    expect(loadCaptureSetup(storage({ [CAPTURE_MODE_KEY]: "camera" }))).toEqual({
      ...defaults,
      mode: "camera",
    });
    expect(
      loadCaptureSetup(
        storage({
          [CAPTURE_MODE_KEY]: "screen-camera",
          [CAPTURE_CAMERA_KEY]: "false",
          [CAPTURE_MIC_KEY]: "false",
          [CAPTURE_SYSTEM_AUDIO_KEY]: "false",
        }),
      ),
    ).toEqual({ cameraOn: false, micOn: false, mode: "screen", systemAudio: false });
  });

  it("drops a camera mode when the camera was off or the value is junk", () => {
    expect(normalizeCaptureSetup("camera", false)).toMatchObject({
      cameraOn: false,
      mode: "screen",
    });
    expect(normalizeCaptureSetup("nonsense", true)).toMatchObject({
      cameraOn: false,
      mode: "screen",
    });
  });

  it("writes every key, and a blocked storage write does not throw", () => {
    const writes: [string, string][] = [];
    saveCaptureSetup(
      { setItem: (key, value) => writes.push([key, value]) },
      {
        cameraOn: false,
        micOn: false,
        mode: "screen",
        systemAudio: true,
      },
    );
    expect(writes).toEqual([
      [CAPTURE_MODE_KEY, "screen"],
      [CAPTURE_CAMERA_KEY, "false"],
      [CAPTURE_MIC_KEY, "false"],
      [CAPTURE_SYSTEM_AUDIO_KEY, "true"],
    ]);
    expect(() =>
      saveCaptureSetup(
        {
          setItem: () => {
            throw new Error("quota");
          },
        },
        defaults,
      ),
    ).not.toThrow();
  });
});
