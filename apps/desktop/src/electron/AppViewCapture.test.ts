import * as Electron from "electron";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { captureAppView } from "./AppViewCapture.ts";

const mocks = vi.hoisted(() => {
  const fromWebContents = vi.fn();
  const fromId = vi.fn();
  let backgroundProof = false;
  return {
    fromWebContents,
    fromId,
    setBackgroundProof: (value: boolean) => {
      backgroundProof = value;
    },
    isBackgroundProof: () => backgroundProof,
  };
});

vi.mock("electron", () => ({
  BrowserWindow: {
    fromWebContents: mocks.fromWebContents,
  },
  webContents: {
    fromId: mocks.fromId,
  },
}));

vi.mock("./ElectronWindow.ts", () => ({
  isBackgroundProof: () => mocks.isBackgroundProof(),
}));

function makeImage(input: {
  width: number;
  height: number;
  bytes: number;
  empty?: boolean;
}): Electron.NativeImage {
  let width = input.width;
  let height = input.height;
  let bytes = input.bytes;
  const image = {
    isEmpty: () => input.empty === true,
    getSize: () => ({ width, height }),
    toPNG: () => Buffer.alloc(bytes, 0x7f),
    resize: (options: { width?: number }) => {
      const nextWidth = options.width ?? width;
      const ratio = nextWidth / Math.max(1, width);
      const nextHeight = Math.max(1, Math.round(height * ratio));
      const nextBytes = Math.max(64, Math.round(bytes * ratio * ratio));
      return makeImage({ width: nextWidth, height: nextHeight, bytes: nextBytes });
    },
  };
  return image as unknown as Electron.NativeImage;
}

function makeOwner(
  capturePage = vi.fn(async () => makeImage({ width: 800, height: 600, bytes: 2048 })),
) {
  return {
    isDestroyed: () => false,
    getZoomFactor: () => 1,
    capturePage,
  } as unknown as Electron.WebContents & { capturePage: typeof capturePage };
}

function makeWindow(
  owner: Electron.WebContents,
  overrides: Partial<{
    minimized: boolean;
    visible: boolean;
    destroyed: boolean;
    contentBounds: Electron.Rectangle;
  }> = {},
) {
  return {
    isDestroyed: () => overrides.destroyed === true,
    isMinimized: () => overrides.minimized === true,
    isVisible: () => overrides.visible ?? true,
    getContentBounds: () => overrides.contentBounds ?? { x: 0, y: 0, width: 1200, height: 800 },
    webContents: owner,
  } as unknown as Electron.BrowserWindow;
}

describe("captureAppView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.setBackgroundProof(false);
  });

  it("captures an editor-frame rect scaled by zoom and clamped to content bounds", async () => {
    const owner = makeOwner();
    (owner as unknown as { getZoomFactor: () => number }).getZoomFactor = () => 1.25;
    mocks.fromWebContents.mockReturnValue(makeWindow(owner));

    const reply = await captureAppView(
      owner,
      {
        kind: "editor-frame",
        rect: { x: -10, y: 40, width: 1000, height: 700 },
      },
      { appTab: () => undefined, t3View: () => undefined },
    );

    expect(reply.ok).toBe(true);
    expect(owner.capturePage).toHaveBeenCalledWith({
      x: 0,
      y: 50,
      width: 1200,
      height: 750,
    });
    if (reply.ok) {
      expect(reply.mimeType).toBe("image/png");
      expect(reply.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
      expect(reply.width).toBe(800);
      expect(reply.height).toBe(600);
      expect(reply.byteLength).toBe(2048);
    }
  });

  it("captures an app-tab WebContents directly without capturing the host window", async () => {
    const owner = makeOwner();
    const tabCapture = vi.fn(async () => makeImage({ width: 900, height: 500, bytes: 4096 }));
    const tabContents = {
      isDestroyed: () => false,
      capturePage: tabCapture,
    } as unknown as Electron.WebContents;
    mocks.fromWebContents.mockReturnValue(makeWindow(owner));

    const reply = await captureAppView(
      owner,
      { kind: "app-tab", id: "drawdb" },
      {
        appTab: (id, targetOwner) =>
          id === "drawdb" && targetOwner === owner ? tabContents : undefined,
        t3View: () => undefined,
      },
    );

    expect(reply.ok).toBe(true);
    expect(tabCapture).toHaveBeenCalledWith();
    expect(owner.capturePage).not.toHaveBeenCalled();
  });

  it("verifies workspace-webview guest ownership before capturing", async () => {
    const owner = makeOwner();
    const otherOwner = makeOwner();
    const guestCapture = vi.fn(async () => makeImage({ width: 640, height: 480, bytes: 1024 }));
    mocks.fromWebContents.mockReturnValue(makeWindow(owner));
    mocks.fromId.mockReturnValue({
      isDestroyed: () => false,
      getType: () => "webview",
      hostWebContents: otherOwner,
      capturePage: guestCapture,
    });

    const foreignReply = await captureAppView(
      owner,
      { kind: "workspace-webview", guestWebContentsId: 42 },
      { appTab: () => undefined, t3View: () => undefined },
    );
    expect(foreignReply).toEqual({
      ok: false,
      code: "unavailable",
      message: "The app view is no longer attached to this window.",
    });
    expect(guestCapture).not.toHaveBeenCalled();

    mocks.fromId.mockReturnValue({
      isDestroyed: () => false,
      getType: () => "webview",
      hostWebContents: owner,
      capturePage: guestCapture,
    });
    const ownedReply = await captureAppView(
      owner,
      { kind: "workspace-webview", guestWebContentsId: 42 },
      { appTab: () => undefined, t3View: () => undefined },
    );
    expect(ownedReply.ok).toBe(true);
    expect(guestCapture).toHaveBeenCalledOnce();
  });

  it("refuses minimized or hidden windows unless background proof mode is active", async () => {
    const owner = makeOwner();
    mocks.fromWebContents.mockReturnValue(makeWindow(owner, { minimized: true }));
    expect(
      await captureAppView(
        owner,
        { kind: "editor-frame", rect: { x: 0, y: 0, width: 400, height: 300 } },
        { appTab: () => undefined, t3View: () => undefined },
      ),
    ).toMatchObject({ ok: false, code: "minimized" });

    mocks.fromWebContents.mockReturnValue(makeWindow(owner, { visible: false }));
    expect(
      await captureAppView(
        owner,
        { kind: "editor-frame", rect: { x: 0, y: 0, width: 400, height: 300 } },
        { appTab: () => undefined, t3View: () => undefined },
      ),
    ).toMatchObject({ ok: false, code: "hidden" });

    mocks.setBackgroundProof(true);
    expect(
      await captureAppView(
        owner,
        { kind: "editor-frame", rect: { x: 0, y: 0, width: 400, height: 300 } },
        { appTab: () => undefined, t3View: () => undefined },
      ),
    ).toMatchObject({ ok: true });
  });

  it("downscales large screenshots below the 8 MiB attachment budget and rejects empty frames", async () => {
    const owner = makeOwner(
      vi.fn(async () => makeImage({ width: 3200, height: 2000, bytes: 18 * 1024 * 1024 })),
    );
    mocks.fromWebContents.mockReturnValue(makeWindow(owner));

    const scaled = await captureAppView(
      owner,
      { kind: "editor-frame", rect: { x: 0, y: 0, width: 800, height: 500 } },
      { appTab: () => undefined, t3View: () => undefined },
    );
    expect(scaled.ok).toBe(true);
    if (scaled.ok) {
      expect(scaled.width).toBeLessThanOrEqual(1600);
      expect(scaled.byteLength).toBeLessThanOrEqual(8 * 1024 * 1024);
    }

    owner.capturePage.mockResolvedValueOnce(
      makeImage({ width: 0, height: 0, bytes: 0, empty: true }),
    );
    const empty = await captureAppView(
      owner,
      { kind: "editor-frame", rect: { x: 0, y: 0, width: 800, height: 500 } },
      { appTab: () => undefined, t3View: () => undefined },
    );
    expect(empty).toMatchObject({ ok: false, code: "empty" });
  });
});
