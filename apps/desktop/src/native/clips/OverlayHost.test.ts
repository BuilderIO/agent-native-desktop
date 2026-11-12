// @effect-diagnostics nodeBuiltinImport:off -- Owned native-window lifecycle fixtures.
import * as NodeEvents from "node:events";
import type * as Electron from "electron";
import { describe, expect, it, vi } from "vite-plus/test";
import { createRecorderOverlays, normalizedRegion, type OverlayMode } from "./OverlayHost.ts";
function fixture() {
  const windows = new Map<OverlayMode, ReturnType<typeof makeWindow>>();
  const signals = new Map<OverlayMode, ReturnType<typeof Promise.withResolvers<void>>>();
  const signal = (mode: OverlayMode) => {
    let value = signals.get(mode);
    if (!value) {
      value = Promise.withResolvers<void>();
      signals.set(mode, value);
    }
    return value;
  };
  function makeWindow(mode: OverlayMode) {
    const window = Object.assign(new NodeEvents.EventEmitter(), {
      webContents: new NodeEvents.EventEmitter(),
      setBounds: vi.fn(),
      setIgnoreMouseEvents: vi.fn(),
      showInactive: vi.fn(() => signal(mode).resolve()),
      destroy: vi.fn(() => {
        windows.delete(mode);
        window.emit("closed");
      }),
    });
    windows.set(mode, window);
    return window;
  }
  const create = vi.fn(
    async (mode: OverlayMode) => makeWindow(mode) as unknown as Electron.BrowserWindow,
  );
  const show = vi.fn();
  const hide = vi.fn();
  const bounds = { x: 1280, y: 0, width: 1280, height: 800 };
  const overlays = createRecorderOverlays({
    window: create,
    existing: (mode) => windows.get(mode) as unknown as Electron.BrowserWindow,
    display: () => ({ bounds }) as Electron.Display,
    hideRecorder: hide,
    showRecorder: show,
  });
  return {
    overlays,
    create,
    makeWindow,
    windows,
    show,
    hide,
    bounds,
    shown: (mode: OverlayMode) => signal(mode).promise,
  };
}
describe("native recording overlays", () => {
  it("keeps countdown pending until its own result and cancels on renderer failure", async () => {
    const f = fixture();
    const result = f.overlays.open("countdown");
    await f.shown("countdown");
    const window = f.windows.get("countdown")!;
    expect(window.setBounds).toHaveBeenCalledWith(f.bounds);
    expect(f.hide).toHaveBeenCalledOnce();
    expect(() => f.overlays.complete("region", false)).toThrow("no longer active");
    expect(() => f.overlays.complete("countdown", "yes")).toThrow("Invalid");
    f.overlays.complete("countdown", true);
    await expect(result).resolves.toBe(true);
    expect(window.destroy).toHaveBeenCalledOnce();
    expect(() => f.overlays.complete("countdown", true)).toThrow("no longer active");
    const failure = f.overlays.open("region");
    const rejected = expect(failure).rejects.toThrow("closed unexpectedly");
    await f.shown("region");
    f.windows.get("region")!.webContents.emit("render-process-gone");
    await rejected;
    expect(f.show).toHaveBeenCalledOnce();
  });
  it("accepts bounded normalized regions and refuses invalid coordinates without completing", async () => {
    const f = fixture();
    const result = f.overlays.open("region");
    await f.shown("region");
    for (const invalid of [
      { x: -1, y: 0, width: 0.5, height: 0.5 },
      { x: 0.8, y: 0, width: 0.5, height: 0.5 },
      { x: 0, y: 0, width: Number.NaN, height: 0.5 },
    ])
      expect(() => f.overlays.complete("region", invalid)).toThrow("Invalid");
    const rect = { x: 0.1, y: 0.1, width: 0.7, height: 0.6 };
    f.overlays.complete("region", rect);
    await expect(result).resolves.toEqual(rect);
    expect(normalizedRegion({ ...rect, height: 0 })).toBeUndefined();
  });
  it("settles cancellation while a window is still loading and never shows a late window", async () => {
    const f = fixture();
    const loading = Promise.withResolvers<Electron.BrowserWindow>();
    f.create.mockReturnValueOnce(loading.promise);
    const result = f.overlays.open("countdown");
    f.overlays.clear();
    await expect(result).resolves.toBe(false);
    const window = f.makeWindow("countdown");
    loading.resolve(window as unknown as Electron.BrowserWindow);
    await Promise.resolve();
    expect(window.showInactive).not.toHaveBeenCalled();
    expect(window.destroy).toHaveBeenCalledOnce();
  });
  it("never positions or shows guides that load after clear", async () => {
    const f = fixture();
    const loading = Promise.withResolvers<Electron.BrowserWindow>();
    f.create.mockReturnValueOnce(loading.promise);
    const guides = f.overlays.showGuides([
      { id: "guide-1", x: 0.2, y: 0.2, width: 0.3, height: 0.3 },
    ]);
    const window = f.makeWindow("guides");
    f.overlays.clear();
    loading.resolve(window as unknown as Electron.BrowserWindow);
    await guides;
    expect(window.setBounds).not.toHaveBeenCalled();
    expect(window.showInactive).not.toHaveBeenCalled();
    expect(f.overlays.state().rects).toEqual([]);
  });
  it.each(["guides", "border"] as const)(
    "does not show replaced %s after its old document loads",
    async (mode) => {
      const f = fixture();
      const loading = Promise.withResolvers<Electron.BrowserWindow>();
      f.create.mockReturnValueOnce(loading.promise);
      const window = f.makeWindow(mode);
      const rect = { x: 0.1, y: 0.1, width: 0.7, height: 0.6 };
      const showing =
        mode === "border"
          ? f.overlays.showBorder(rect)
          : f.overlays.showGuides([{ id: "guide-1", ...rect }]);
      window.destroy();
      const replacement = f.makeWindow(mode);
      loading.resolve(window as unknown as Electron.BrowserWindow);
      await showing;
      expect(window.setBounds).not.toHaveBeenCalled();
      expect(window.showInactive).not.toHaveBeenCalled();
      expect(f.windows.get(mode)).toBe(replacement);
      expect(replacement.destroy).not.toHaveBeenCalled();
    },
  );
  it.each(["hide", "clear", "replace"] as const)(
    "does not show a preparing window that finishes loading after %s",
    async (boundary) => {
      const f = fixture();
      const loading = Promise.withResolvers<Electron.BrowserWindow>();
      f.create.mockReturnValueOnce(loading.promise);
      const window = f.makeWindow("preparing");
      const showing = f.overlays.showPreparing();
      if (boundary === "clear") f.overlays.clear();
      else f.overlays.hidePreparing();
      const replacement = boundary === "replace" ? f.makeWindow("preparing") : undefined;
      if (replacement) {
        f.create.mockResolvedValueOnce(replacement as unknown as Electron.BrowserWindow);
        await f.overlays.showPreparing();
      }
      loading.resolve(window as unknown as Electron.BrowserWindow);
      await showing;
      expect(window.setBounds).not.toHaveBeenCalled();
      expect(window.setIgnoreMouseEvents).not.toHaveBeenCalled();
      expect(window.showInactive).not.toHaveBeenCalled();
      if (replacement) {
        expect(f.windows.get("preparing")).toBe(replacement);
        expect(replacement.showInactive).toHaveBeenCalledOnce();
        expect(replacement.destroy).not.toHaveBeenCalled();
      }
    },
  );
  it("marks the recording border as click-through and drops stale pending borders", async () => {
    const f = fixture();
    const rect = { x: 0.1, y: 0.1, width: 0.7, height: 0.6 };
    await f.overlays.showBorder(rect);
    expect(f.windows.get("border")!.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    expect(f.overlays.state().rect).toEqual(rect);
    f.overlays.clear();
    const loading = Promise.withResolvers<Electron.BrowserWindow>();
    f.create.mockReturnValueOnce(loading.promise);
    const border = f.overlays.showBorder(rect);
    f.overlays.clear();
    const window = f.makeWindow("border");
    loading.resolve(window as unknown as Electron.BrowserWindow);
    await border;
    expect(window.showInactive).not.toHaveBeenCalled();
    expect(window.destroy).toHaveBeenCalledOnce();
    expect(f.overlays.state().rect).toBeNull();
  });
});
