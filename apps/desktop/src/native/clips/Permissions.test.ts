import { describe, expect, it, vi } from "vite-plus/test";
import {
  openRecorderPermission,
  recorderPermissions,
  requestRecorderScreenPermission,
} from "./Permissions.ts";
const mocks = vi.hoisted(() => ({
  media: vi.fn(),
  accessibility: vi.fn(),
  open: vi.fn(),
  sources: vi.fn(),
}));
vi.mock("electron", () => ({
  systemPreferences: {
    getMediaAccessStatus: mocks.media,
    isTrustedAccessibilityClient: mocks.accessibility,
  },
  shell: { openExternal: mocks.open },
  desktopCapturer: { getSources: mocks.sources },
}));
describe("recorder permission recovery", () => {
  it("reads known grants without prompting and leaves unavailable checks unknown", () => {
    mocks.sources.mockReset();
    mocks.media.mockImplementation((kind: string) =>
      kind === "screen" ? "unknown" : kind === "camera" ? "denied" : "granted",
    );
    mocks.accessibility.mockReturnValue(false);
    expect(recorderPermissions("darwin")).toEqual({
      screen: null,
      camera: false,
      microphone: true,
      speech: null,
      accessibility: false,
      inputMonitoring: null,
    });
    expect(mocks.accessibility).toHaveBeenCalledExactlyOnceWith(false);
    // Status is polled every second while the recorder's permission banner is up, so a status read
    // must never probe capture access: registering an app with macOS (and prompting) belongs to the
    // person's Screen action only.
    expect(mocks.sources).not.toHaveBeenCalled();
    expect(recorderPermissions("linux")).toBeNull();
  });
  it.each(["not-determined", "unknown"])(
    "requests unestablished screen access (%s) and reads back the actual grant",
    async (status) => {
      mocks.sources.mockReset();
      mocks.media.mockReturnValue(status);
      mocks.sources.mockImplementation(async () => {
        mocks.media.mockReturnValue("granted");
        return [];
      });
      await expect(requestRecorderScreenPermission("darwin")).resolves.toBe(true);
      expect(mocks.sources).toHaveBeenCalledOnce();
    },
  );
  it.each(["denied", "restricted", "granted"])(
    "does not request screen access again for %s",
    async (status) => {
      mocks.sources.mockReset();
      mocks.media.mockReturnValue(status);
      await expect(requestRecorderScreenPermission("darwin")).resolves.toBe(status === "granted");
      expect(mocks.sources).not.toHaveBeenCalled();
    },
  );
  it.each(["denied", "restricted"])(
    "returns false when the OS request rejects after access becomes %s",
    async (status) => {
      mocks.sources.mockReset();
      mocks.media.mockReturnValue("not-determined");
      mocks.sources.mockImplementation(async () => {
        mocks.media.mockReturnValue(status);
        throw new Error("Failed to get sources.");
      });
      await expect(requestRecorderScreenPermission("darwin")).resolves.toBe(false);
      expect(mocks.sources).toHaveBeenCalledOnce();
    },
  );
  it("does not infer consent from returned sources and propagates enumeration failure", async () => {
    mocks.sources.mockReset();
    mocks.media.mockReturnValue("not-determined");
    mocks.sources.mockResolvedValue([{ id: "screen:1" }]);
    await expect(requestRecorderScreenPermission("darwin")).resolves.toBe(false);
    mocks.sources.mockRejectedValue(new Error("Capture request failed"));
    await expect(requestRecorderScreenPermission("darwin")).rejects.toThrow(
      "Capture request failed",
    );
    expect(mocks.sources).toHaveBeenCalledTimes(2);
    mocks.sources.mockClear();
    await expect(requestRecorderScreenPermission("win32")).resolves.toBe(true);
    expect(mocks.sources).not.toHaveBeenCalled();
  });
  it("registers the app on an explicit recovery request when an absent row reports denied", async () => {
    mocks.sources.mockReset().mockResolvedValue([]);
    mocks.media.mockReturnValue("denied");
    await expect(requestRecorderScreenPermission("darwin", true)).resolves.toBe(false);
    expect(mocks.sources).toHaveBeenCalledOnce();
    mocks.sources.mockClear();
    mocks.media.mockReturnValue("restricted");
    await expect(requestRecorderScreenPermission("darwin", true)).resolves.toBe(false);
    expect(mocks.sources).not.toHaveBeenCalled();
  });
  it("opens only allowlisted privacy destinations and never falls back after rejection", async () => {
    mocks.open.mockReset();
    mocks.open.mockResolvedValue(undefined);
    await openRecorderPermission("darwin", "screen");
    expect(mocks.open).toHaveBeenLastCalledWith(
      "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture",
    );
    await openRecorderPermission("win32", "camera");
    expect(mocks.open).toHaveBeenLastCalledWith("ms-settings:privacy-webcam");
    for (const pane of ["__proto__", "toString", "https://example.invalid", undefined])
      await expect(openRecorderPermission("darwin", pane)).rejects.toThrow(
        "Unknown permission settings",
      );
    expect(mocks.open).toHaveBeenCalledTimes(2);
    mocks.open.mockRejectedValueOnce(new Error("QA test refused"));
    await expect(openRecorderPermission("darwin", "microphone")).rejects.toThrow("QA test refused");
    expect(mocks.open).toHaveBeenCalledTimes(3);
  });
});
