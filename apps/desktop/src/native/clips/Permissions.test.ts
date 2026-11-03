import { describe, expect, it, vi } from "vite-plus/test";
import { openRecorderPermission, recorderPermissions } from "./Permissions.ts";
const mocks = vi.hoisted(() => ({ media: vi.fn(), accessibility: vi.fn(), open: vi.fn() }));
vi.mock("electron", () => ({
  systemPreferences: {
    getMediaAccessStatus: mocks.media,
    isTrustedAccessibilityClient: mocks.accessibility,
  },
  shell: { openExternal: mocks.open },
}));
describe("recorder permission recovery", () => {
  it("reads known grants without prompting and leaves unavailable checks unknown", () => {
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
    expect(recorderPermissions("linux")).toBeNull();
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
