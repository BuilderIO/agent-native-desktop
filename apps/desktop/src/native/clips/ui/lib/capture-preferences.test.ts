import { describe, expect, it } from "vite-plus/test";
import {
  CAPTURE_CAMERA_KEY,
  CAPTURE_MIC_KEY,
  CAPTURE_MODE_KEY,
  CAPTURE_SOURCE_KEY,
  CAPTURE_SYSTEM_AUDIO_KEY,
  loadCaptureSetup,
  normalizeCaptureSetup,
  normalizeCaptureSource,
  saveCaptureSetup,
} from "./capture-preferences.ts";

const storage = (values: Record<string, string>) => ({
  getItem: (key: string) => values[key] ?? null,
  setItem: () => {},
});
const defaults = {
  cameraOn: true,
  micOn: true,
  mode: "screen-camera",
  source: "full-screen",
  systemAudio: true,
} as const;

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
    ).toEqual({
      cameraOn: false,
      micOn: false,
      mode: "screen",
      source: "full-screen",
      systemAudio: false,
    });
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
        source: "window",
        systemAudio: true,
      },
    );
    expect(writes).toEqual([
      [CAPTURE_MODE_KEY, "screen"],
      [CAPTURE_CAMERA_KEY, "false"],
      [CAPTURE_MIC_KEY, "false"],
      [CAPTURE_SYSTEM_AUDIO_KEY, "true"],
      [CAPTURE_SOURCE_KEY, "window"],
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

  // Source app.tsx:554/1105/3758 + 564-567: the chosen source is remembered, region only exists on macOS.
  it("restores the saved source and writes it back on save", () => {
    expect(loadCaptureSetup(storage({ [CAPTURE_SOURCE_KEY]: "region" })).source).toBe("region");
    expect(loadCaptureSetup(storage({ [CAPTURE_SOURCE_KEY]: "window" })).source).toBe("window");
    expect(loadCaptureSetup(storage({ [CAPTURE_SOURCE_KEY]: "region" }), false).source).toBe(
      "full-screen",
    );
    expect(loadCaptureSetup(storage({ [CAPTURE_SOURCE_KEY]: "nonsense" })).source).toBe(
      "full-screen",
    );
    const written: Record<string, string> = {};
    saveCaptureSetup(
      { setItem: (k: string, v: string) => void (written[k] = v) },
      { cameraOn: true, micOn: true, mode: "screen-camera", source: "region", systemAudio: true },
    );
    expect(written[CAPTURE_SOURCE_KEY]).toBe("region");
    expect(normalizeCaptureSource("region", false)).toBe("full-screen");
    expect(normalizeCaptureSource("window", false)).toBe("window");
  });

  it("a camera-only setup forgets the source rather than restoring a region behind it", () => {
    const written: Record<string, string> = {};
    saveCaptureSetup(
      { setItem: (k: string, v: string) => void (written[k] = v) },
      { cameraOn: true, micOn: true, mode: "camera", source: "region", systemAudio: true },
    );
    expect(written[CAPTURE_SOURCE_KEY]).toBe("full-screen");
  });
});
