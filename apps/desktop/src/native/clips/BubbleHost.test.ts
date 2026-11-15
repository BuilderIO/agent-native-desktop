import { expect, it, vi } from "vite-plus/test";
import { createBubbleHost } from "./BubbleHost.ts";

vi.mock("electron", () => ({
  screen: {
    getCursorScreenPoint: () => ({ x: 5000, y: 5000 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }),
  },
}));

it("persists size before resizing and rejects invalid masks", async () => {
  const setBounds = vi.fn();
  const setPosition = vi.fn();
  const window = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 10, y: 20, width: 216, height: 256 }),
    setBounds,
    setPosition,
    setIgnoreMouseEvents: vi.fn(),
  } as unknown as Electron.BrowserWindow;
  const saveSize = vi
    .fn()
    .mockRejectedValueOnce(new Error("save failed"))
    .mockResolvedValue(undefined);
  const host = createBubbleHost({
    window: () => window,
    cameraDeviceId: () => "camera",
    cutout: () => true,
    close: vi.fn(),
    notify: vi.fn(),
    loadSize: async () => "small",
    saveSize,
  });
  await expect(host.handle({ operation: "size", size: "medium" })).rejects.toThrow("save failed");
  expect(setBounds).not.toHaveBeenCalled();
  await host.handle({ operation: "size", size: "medium" });
  expect(setBounds).toHaveBeenCalledWith({ x: 10, y: -52, width: 288, height: 328 });
  await expect(
    host.handle({ operation: "hitMask", mask: { cols: 129, rows: 1, bits: [] } }),
  ).rejects.toThrow("Invalid camera hit mask");
  await host.handle({ operation: "dragStart" });
  await host.handle({ operation: "dragMove" });
  expect(setPosition).toHaveBeenCalledWith(10, 20);
  host.stop();
});

it("applies overlapping size changes in the user's click order", async () => {
  const first = Promise.withResolvers<void>();
  const setBounds = vi.fn();
  const window = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 10, y: 20, width: 216, height: 256 }),
    setBounds,
  } as unknown as Electron.BrowserWindow;
  const host = createBubbleHost({
    window: () => window,
    cameraDeviceId: () => undefined,
    cutout: () => false,
    close: vi.fn(),
    notify: vi.fn(),
    loadSize: async () => "small",
    saveSize: async (size) => {
      if (size === "medium") await first.promise;
    },
  });
  const medium = host.handle({ operation: "size", size: "medium" });
  const small = host.handle({ operation: "size", size: "small" });
  first.resolve();
  await Promise.all([medium, small]);
  expect(setBounds).toHaveBeenLastCalledWith(expect.objectContaining({ width: 216, height: 256 }));
  host.stop();
});
