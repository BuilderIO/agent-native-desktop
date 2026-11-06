import { describe, expect, it } from "vite-plus/test";
import {
  CAPTURE_CAMERA_KEY,
  CAPTURE_MODE_KEY,
  loadCaptureSetup,
  normalizeCaptureSetup,
  saveCaptureSetup,
} from "./capture-preferences.ts";

const storage = (values: Record<string, string>) => ({
  getItem: (key: string) => values[key] ?? null,
  setItem: () => {},
});

describe("capture preferences", () => {
  // Source app.tsx:1087-1095: a fresh account opens on screen+camera with the camera on.
  it("defaults to screen-camera with the camera on, like the source", () => {
    expect(loadCaptureSetup(storage({}))).toEqual({ cameraOn: true, mode: "screen-camera" });
    expect(loadCaptureSetup(undefined)).toEqual({ cameraOn: true, mode: "screen-camera" });
  });

  it("restores the last mode and camera choice", () => {
    expect(loadCaptureSetup(storage({ [CAPTURE_MODE_KEY]: "camera" }))).toEqual({
      cameraOn: true,
      mode: "camera",
    });
    expect(
      loadCaptureSetup(
        storage({ [CAPTURE_MODE_KEY]: "screen-camera", [CAPTURE_CAMERA_KEY]: "false" }),
      ),
    ).toEqual({ cameraOn: false, mode: "screen" });
  });

  it("drops a camera mode when the camera was off or the value is junk", () => {
    expect(normalizeCaptureSetup("camera", false)).toEqual({ cameraOn: false, mode: "screen" });
    expect(normalizeCaptureSetup("nonsense", true)).toEqual({ cameraOn: false, mode: "screen" });
  });

  it("writes both keys, and a blocked storage write does not throw", () => {
    const writes: [string, string][] = [];
    saveCaptureSetup(
      { setItem: (key, value) => writes.push([key, value]) },
      { cameraOn: false, mode: "screen" },
    );
    expect(writes).toEqual([
      [CAPTURE_MODE_KEY, "screen"],
      [CAPTURE_CAMERA_KEY, "false"],
    ]);
    expect(() =>
      saveCaptureSetup(
        {
          setItem: () => {
            throw new Error("quota");
          },
        },
        { cameraOn: true, mode: "camera" },
      ),
    ).not.toThrow();
  });
});
