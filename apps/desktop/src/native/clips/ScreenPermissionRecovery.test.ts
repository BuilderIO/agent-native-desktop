import { describe, expect, it, vi } from "vite-plus/test";
import { createScreenPermissionRecovery } from "./ScreenPermissionRecovery.ts";
const mocks = vi.hoisted(() => ({
  show: vi.fn(),
  close: vi.fn(),
  open: vi.fn(),
  sources: vi.fn(),
  media: vi.fn(),
}));
vi.mock("../../permissions/MacPermissionHelper.ts", () => ({
  MacPermissionHelper: class {
    show = mocks.show;
    close = mocks.close;
  },
}));
vi.mock("electron", () => ({
  app: { isPackaged: true },
  shell: { openExternal: mocks.open },
  desktopCapturer: { getSources: mocks.sources },
  systemPreferences: { getMediaAccessStatus: mocks.media },
}));
describe("screen access recovery", () => {
  it("makes one explicit registration probe even when macOS initially reports denied", async () => {
    mocks.media.mockReturnValue("denied");
    mocks.sources.mockResolvedValue([]);
    const recovery = createScreenPermissionRecovery(
      "darwin",
      "/bundle/clips/preload.cjs",
      "/bundle/Resources",
    );
    expect(await recovery.request()).toBe(false);
    expect(mocks.sources).toHaveBeenCalledExactlyOnceWith({
      types: ["screen"],
      thumbnailSize: { width: 1, height: 1 },
    });
  });
  it("opens the exact screen pane before showing the existing draggable-bundle helper", async () => {
    mocks.open.mockReset().mockResolvedValue(undefined);
    mocks.show.mockReset().mockResolvedValue(undefined);
    const recovery = createScreenPermissionRecovery(
      "darwin",
      "/bundle/clips/preload.cjs",
      "/bundle/Resources",
    );
    await recovery.open();
    expect(mocks.open).toHaveBeenCalledExactlyOnceWith(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    );
    expect(mocks.show).toHaveBeenCalledWith(
      "screen-recording",
      "/bundle/mac-permission-preload.cjs",
      null,
      expect.arrayContaining(["/bundle/Resources/icon.png"]),
    );
    expect(mocks.open.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.show.mock.invocationCallOrder[0]!,
    );
    recovery.close();
    expect(mocks.close).toHaveBeenCalledOnce();
  });
  it("does not create a helper when closed while Settings is opening", async () => {
    mocks.show.mockReset();
    let opened!: () => void;
    mocks.open.mockReset().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          opened = resolve;
        }),
    );
    const recovery = createScreenPermissionRecovery(
      "darwin",
      "/bundle/clips/preload.cjs",
      "/bundle/Resources",
    );
    const pending = recovery.open();
    recovery.close();
    opened();
    await pending;
    expect(mocks.show).not.toHaveBeenCalled();
  });

  it("ignores an older Settings opening after a newer recovery was opened", async () => {
    mocks.show.mockReset().mockResolvedValue(undefined);
    let firstOpened!: () => void;
    mocks.open
      .mockReset()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            firstOpened = resolve;
          }),
      )
      .mockResolvedValueOnce(undefined);
    const recovery = createScreenPermissionRecovery(
      "darwin",
      "/bundle/clips/preload.cjs",
      "/bundle/Resources",
    );
    const stale = recovery.open();
    await recovery.open();
    expect(mocks.show).toHaveBeenCalledOnce();
    firstOpened();
    await stale;
    expect(mocks.show).toHaveBeenCalledOnce();
  });

  it("bounds a pending registration probe without starting a second probe", async () => {
    vi.useFakeTimers();
    mocks.media.mockReset().mockReturnValue("denied");
    let finishProbe!: () => void;
    mocks.sources.mockReset().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishProbe = resolve;
        }),
    );
    const recovery = createScreenPermissionRecovery(
      "darwin",
      "/bundle/clips/preload.cjs",
      "/bundle/Resources",
    );
    const firstResult = vi.fn();
    const secondResult = vi.fn();
    try {
      void recovery.request().then(firstResult);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(firstResult).toHaveBeenCalledExactlyOnceWith(false);
      void recovery.request().then(secondResult);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(secondResult).toHaveBeenCalledExactlyOnceWith(false);
      expect(mocks.sources).toHaveBeenCalledOnce();
    } finally {
      recovery.close();
      finishProbe();
      await Promise.resolve();
      vi.useRealTimers();
    }
  });

  it("settles a pending registration request when recovery closes", async () => {
    mocks.media.mockReset().mockReturnValue("denied");
    let finishProbe!: () => void;
    mocks.sources.mockReset().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishProbe = resolve;
        }),
    );
    const recovery = createScreenPermissionRecovery(
      "darwin",
      "/bundle/clips/preload.cjs",
      "/bundle/Resources",
    );
    const result = vi.fn();
    void recovery.request().then(result);
    recovery.close();
    await Promise.resolve();
    await Promise.resolve();
    try {
      expect(result).toHaveBeenCalledExactlyOnceWith(false);
    } finally {
      finishProbe();
    }
  });

  it.each(["restricted", "granted"])("does not probe when screen status is %s", async (status) => {
    mocks.sources.mockReset();
    mocks.media.mockReset().mockReturnValue(status);
    const recovery = createScreenPermissionRecovery(
      "darwin",
      "/bundle/clips/preload.cjs",
      "/bundle/Resources",
    );
    expect(await recovery.request()).toBe(status === "granted");
    expect(mocks.sources).not.toHaveBeenCalled();
    recovery.close();
  });

  it("does not continue after a refused Settings action", async () => {
    mocks.show.mockClear();
    mocks.open.mockRejectedValue(new Error("QA test refused"));
    const recovery = createScreenPermissionRecovery(
      "darwin",
      "/bundle/clips/preload.cjs",
      "/bundle/Resources",
    );
    await expect(recovery.open()).rejects.toThrow("QA test refused");
    expect(mocks.show).not.toHaveBeenCalled();
  });
});
