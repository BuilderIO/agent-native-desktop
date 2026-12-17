import { expect, it, vi } from "vite-plus/test";
import { createNativeWindowTiler, tileRects, type Rect } from "./NativeWindowTiler.ts";

const shellWindow = (bounds: Rect, overrides: Partial<{ fullScreen: boolean }> = {}) => ({
  getBounds: () => bounds,
  setBounds: vi.fn(),
  isFullScreen: () => overrides.fullScreen === true,
  isDestroyed: () => false,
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
