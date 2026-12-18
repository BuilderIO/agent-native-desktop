import { expect, it, vi } from "vite-plus/test";
import { createNativeWindowTiler, tileRects, type Rect } from "./NativeWindowTiler.ts";

const shellWindow = (bounds: Rect, overrides: Partial<{ fullScreen: boolean }> = {}) => ({
  getBounds: () => bounds,
  getMinimumSize: () => [640, 600],
  setBounds: vi.fn(),
  isFullScreen: () => overrides.fullScreen === true,
  isDestroyed: () => false,
  isVisible: () => true,
  isMinimized: () => false,
});

it("splits a work area into 38% and 62% with no gap or overlap", () => {
  const { left, right } = tileRects({ x: 0, y: 25, width: 1440, height: 875 });
  expect(left).toEqual({ x: 0, y: 25, width: 547, height: 875 });
  expect(right).toEqual({ x: 547, y: 25, width: 893, height: 875 });
  expect(left.x + left.width).toBe(right.x);
  expect(left.width + right.width).toBe(1440);
});

it("tiles on the display that holds the shell, including a second display left of the primary", () => {
  const second: Rect = { x: -1920, y: 0, width: 1920, height: 1055 };
  const { left, right } = tileRects(second);
  expect(left.x).toBe(-1920);
  expect(right.x + right.width).toBe(0);
  expect(right.y).toBe(0);
});

it("places the native window, then the shell, using that display's work area", async () => {
  const second: Rect = { x: 1440, y: 0, width: 2560, height: 1400 };
  const runScript = vi.fn(async () => "ok");
  const workAreaFor = vi.fn(() => second);
  const shell = shellWindow({ x: 1500, y: 100, width: 900, height: 700 });
  const result = await createNativeWindowTiler({
    platform: "darwin",
    mode: () => "side-by-side",
    workAreaFor,
    runScript,
  }).tile(shell, "DBeaver");
  expect(result).toEqual({ tiled: true });
  expect(workAreaFor).toHaveBeenCalledWith({ x: 1500, y: 100, width: 900, height: 700 });
  expect(runScript).toHaveBeenCalledWith(expect.any(String), [
    "DBeaver",
    "2413",
    "0",
    "1587",
    "1400",
  ]);
  expect(shell.setBounds).toHaveBeenCalledWith({ x: 1440, y: 0, width: 973, height: 1400 });
});

it("targets only the launched browser process when a personal window also exists", async () => {
  const shell = shellWindow({ x: 0, y: 25, width: 1000, height: 700 });
  const runScript = vi.fn(async () => "ok");
  const tiler = createNativeWindowTiler({
    platform: "darwin",
    mode: () => "side-by-side",
    workAreaFor: () => ({ x: 0, y: 25, width: 1440, height: 875 }),
    runScript,
  });
  expect(await tiler.tileProcess(shell, 0)).toEqual({ tiled: false, reason: "invalid-pid" });
  expect(runScript).not.toHaveBeenCalled();
  expect(await tiler.tileProcess(shell, 4096)).toEqual({ tiled: true });
  expect(runScript).toHaveBeenCalledWith(expect.stringContaining("unix id is targetPID"), [
    "pid:4096",
    "640",
    "25",
    "800",
    "875",
  ]);
});

it("keeps AppFlowy clear of the minimum-width shell on a laptop", async () => {
  const shell = shellWindow({ x: 0, y: 25, width: 1000, height: 700 });
  const runScript = vi.fn(async () => "ok");
  const tiler = createNativeWindowTiler({
    platform: "darwin",
    mode: () => "side-by-side",
    workAreaFor: () => ({ x: 0, y: 25, width: 1440, height: 875 }),
    runScript,
  });
  await tiler.tile(shell, "AppFlowy");
  expect(runScript).toHaveBeenCalledWith(expect.any(String), [
    "AppFlowy",
    "640",
    "25",
    "800",
    "875",
  ]);
  expect(shell.setBounds).toHaveBeenCalledWith({ x: 0, y: 25, width: 640, height: 875 });
});

it.each(["move", "resize", "separate", "fullscreen", "hide", "minimize", "close"])(
  "preserves the latest shell layout during AppFlowy startup (%s)",
  async (change) => {
    const bounds = { x: 0, y: 25, width: 1000, height: 700 };
    const state = { fullScreen: false };
    const shell = shellWindow(bounds, state);
    let separate = false;
    const placement = Promise.withResolvers<string>();
    const tiler = createNativeWindowTiler({
      platform: "darwin",
      mode: () => (separate ? "off" : "side-by-side"),
      workAreaFor: () => ({ x: 0, y: 25, width: 1440, height: 875 }),
      runScript: () => placement.promise,
    });
    const pending = tiler.tile(shell, "AppFlowy");
    if (change === "move") shell.getBounds = () => ({ ...bounds, x: 75 });
    if (change === "resize") shell.getBounds = () => ({ ...bounds, width: 900 });
    if (change === "separate") separate = true;
    if (change === "fullscreen") state.fullScreen = true;
    if (change === "hide") shell.isVisible = () => false;
    if (change === "minimize") shell.isMinimized = () => true;
    if (change === "close") shell.isDestroyed = () => true;
    placement.resolve("ok");
    expect(await pending).toMatchObject({ tiled: false });
    expect(shell.setBounds).not.toHaveBeenCalled();
  },
);

it("does not try to place a guest where the shell needs the whole work area", async () => {
  const runScript = vi.fn(async () => "ok");
  const bounds = { x: 0, y: 0, width: 640, height: 800 };
  const result = await createNativeWindowTiler({
    platform: "darwin",
    mode: () => "side-by-side",
    workAreaFor: () => bounds,
    runScript,
  }).tile(shellWindow(bounds), "AppFlowy");
  expect(result.tiled).toBe(false);
  expect(runScript).not.toHaveBeenCalled();
});

it("leaves the shell alone when Accessibility is not granted", async () => {
  const shell = shellWindow({ x: 0, y: 0, width: 1000, height: 800 });
  const result = await createNativeWindowTiler({
    platform: "darwin",
    mode: () => "side-by-side",
    workAreaFor: (bounds) => bounds,
    runScript: async () => {
      throw new Error("osascript is not allowed assistive access. (-1719)");
    },
  }).tile(shell, "AppFlowy");
  expect(result).toEqual({ tiled: false, reason: "accessibility-unavailable" });
  expect(shell.setBounds).not.toHaveBeenCalled();
});

it("leaves the shell alone when the native window never appears", async () => {
  const shell = shellWindow({ x: 0, y: 0, width: 1000, height: 800 });
  const result = await createNativeWindowTiler({
    platform: "darwin",
    mode: () => "side-by-side",
    workAreaFor: (bounds) => bounds,
    runScript: async () => "timeout",
  }).tile(shell, "AppFlowy");
  expect(result).toEqual({ tiled: false, reason: "window-not-found" });
  expect(shell.setBounds).not.toHaveBeenCalled();
});

it("does nothing off macOS, when disabled, or when the shell is full screen", async () => {
  const runScript = vi.fn(async () => "ok");
  const base = { workAreaFor: (bounds: Rect) => bounds, runScript };
  const bounds = { x: 0, y: 0, width: 1000, height: 800 };
  const linux = shellWindow(bounds);
  expect(await createNativeWindowTiler({ ...base, platform: "linux" }).tile(linux, "x")).toEqual({
    tiled: false,
    reason: "unsupported-platform",
  });
  expect(
    await createNativeWindowTiler({ ...base, platform: "darwin", mode: () => "off" }).tile(
      shellWindow(bounds),
      "x",
    ),
  ).toEqual({ tiled: false, reason: "disabled" });
  expect(
    await createNativeWindowTiler({ ...base, platform: "darwin", mode: () => "side-by-side" }).tile(
      shellWindow(bounds, { fullScreen: true }),
      "x",
    ),
  ).toEqual({ tiled: false, reason: "shell-unavailable" });
  expect(runScript).not.toHaveBeenCalled();
});

const pickerLayout = { shellWidth: 880, nativeMinimumWidth: 480 };
const laptop = { x: 0, y: 25, width: 1440, height: 875 };

it("gives the chat and picker 880px and the app the rest on a laptop", async () => {
  const shell = shellWindow({ x: 0, y: 25, width: 1000, height: 700 });
  const runScript = vi.fn(async () => "ok");
  const result = await createNativeWindowTiler({
    platform: "darwin",
    mode: () => "side-by-side",
    workAreaFor: () => laptop,
    runScript,
    onProcessExit: () => () => {},
  }).tileProcess(shell, 77, pickerLayout);
  expect(result).toEqual({ tiled: true });
  expect(runScript).toHaveBeenCalledWith(expect.any(String), ["pid:77", "880", "25", "560", "875"]);
  expect(shell.setBounds).toHaveBeenCalledWith({ x: 0, y: 25, width: 880, height: 875 });
});

it("moves nothing when the display cannot fit the picker layout", async () => {
  const shell = shellWindow({ x: 0, y: 0, width: 1000, height: 700 });
  const runScript = vi.fn(async () => "ok");
  const result = await createNativeWindowTiler({
    platform: "darwin",
    mode: () => "side-by-side",
    workAreaFor: () => ({ x: 0, y: 0, width: 1280, height: 800 }),
    runScript,
  }).tileProcess(shell, 77, pickerLayout);
  expect(result).toEqual({ tiled: false, reason: "insufficient-space" });
  expect(runScript).not.toHaveBeenCalled();
  expect(shell.setBounds).not.toHaveBeenCalled();
});

it("never rearranges for a shell the person is not using", async () => {
  const runScript = vi.fn(async () => "ok");
  const shell = {
    ...shellWindow({ x: 0, y: 25, width: 1000, height: 700 }),
    isFocused: () => false,
  };
  const result = await createNativeWindowTiler({
    platform: "darwin",
    mode: () => "side-by-side",
    workAreaFor: () => laptop,
    runScript,
  }).tileProcess(shell, 77, pickerLayout);
  expect(result).toEqual({ tiled: false, reason: "shell-not-focused" });
  expect(runScript).not.toHaveBeenCalled();
});

it("restores the prior shell bounds when the app quits, unless the person moved the shell", async () => {
  for (const moved of [false, true]) {
    let bounds = { x: 10, y: 50, width: 1000, height: 700 };
    const shell = { ...shellWindow(bounds), getBounds: () => bounds, setBounds: vi.fn() };
    shell.setBounds.mockImplementation((next: typeof bounds) => (bounds = next));
    let quit = () => {};
    const tiler = createNativeWindowTiler({
      platform: "darwin",
      mode: () => "side-by-side",
      workAreaFor: () => laptop,
      runScript: async () => "ok",
      onProcessExit: (_pid, callback) => {
        quit = callback;
        return () => {};
      },
    });
    expect(await tiler.tileProcess(shell, 5, pickerLayout)).toEqual({ tiled: true });
    expect(await tiler.tileProcess(shell, 5, pickerLayout)).toEqual({
      tiled: false,
      reason: "already-tiled",
    });
    if (moved) bounds = { ...bounds, x: 200 };
    quit();
    expect(shell.setBounds).toHaveBeenCalledTimes(moved ? 1 : 2);
    if (!moved) expect(bounds).toEqual({ x: 10, y: 50, width: 1000, height: 700 });
  }
});
