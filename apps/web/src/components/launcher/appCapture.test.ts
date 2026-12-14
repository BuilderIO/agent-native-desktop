import {
  registerAppCaptureTarget,
  resetAppCaptureTargets,
  type AppCaptureTarget,
} from "@agent-native/shell";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const sourceMock = vi.hoisted(() => ({
  hasSource: true,
  source: vi.fn(),
}));

vi.mock("./sourceClient", () => ({
  get hasSource() {
    return sourceMock.hasSource;
  },
  source: (...args: unknown[]) => sourceMock.source(...args),
}));

import { captureAppTarget, isCaptureFresh } from "./appCapture";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("appCapture", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sourceMock.hasSource = true;
    resetAppCaptureTargets();
  });

  afterEach(() => {
    resetAppCaptureTargets();
  });

  it("returns the app-tab PNG only when capture is requested", async () => {
    const target: AppCaptureTarget = {
      key: "editor:drawdb",
      appId: "drawdb",
      appName: "drawDB",
      kind: "app-tab",
      routeKind: "hosted",
      token: "drawdb:open",
    };
    const unregister = registerAppCaptureTarget(target);
    sourceMock.source.mockResolvedValueOnce({
      capture: {
        ok: true,
        dataUrl: SAMPLE_PNG_DATA_URL,
        mimeType: "image/png",
        width: 1,
        height: 1,
        byteLength: 68,
        capturedAt: 1700000000000,
      },
    });

    expect(sourceMock.source).not.toHaveBeenCalled();
    const result = await captureAppTarget(target);
    expect(sourceMock.source).toHaveBeenCalledWith({
      action: "captureView",
      captureKind: "app-tab",
      id: "drawdb",
    });
    expect(result).toMatchObject({
      ok: true,
      screen: {
        appId: target.appId,
        token: target.token,
        dataUrl: SAMPLE_PNG_DATA_URL,
        mimeType: "image/png",
        byteLength: 68,
      },
    });
    unregister();
  });

  it("discards a capture if the target switches or reloads during the async IPC call", async () => {
    const first: AppCaptureTarget = {
      key: "editor:excalidraw",
      appId: "excalidraw",
      appName: "Excalidraw",
      kind: "app-tab",
      routeKind: "hosted",
      url: "https://excalidraw.com/",
      token: "excalidraw:hosted:1",
    };
    registerAppCaptureTarget(first);
    const deferred = Promise.withResolvers<unknown>();
    sourceMock.source.mockReturnValueOnce(deferred.promise);

    const pending = captureAppTarget(first);
    // Simulate edition switch (hosted -> local) while capture IPC is in flight.
    registerAppCaptureTarget({
      ...first,
      routeKind: "local",
      url: "t3code://excalidraw.artcraft.invalid/",
      token: "excalidraw:local:2",
    });
    deferred.resolve({
      capture: {
        ok: true,
        dataUrl: SAMPLE_PNG_DATA_URL,
        mimeType: "image/png",
        width: 1,
        height: 1,
        byteLength: 68,
        capturedAt: 1700000000000,
      },
    });

    const result = await pending;
    expect(result).toEqual({
      ok: false,
      code: "stale",
      message: "The app view changed during capture.",
    });
  });

  it("invalidates a capture after the live URL changes", () => {
    let liveUrl = "https://labs.agent-native.com/mail/inbox";
    const target: AppCaptureTarget = {
      key: "labs:mail",
      appId: "mail",
      appName: "Mail",
      kind: "workspace-webview",
      token: "mail:ready:1",
      getUrl: () => liveUrl,
      getGuestWebContentsId: () => 99,
    };
    registerAppCaptureTarget(target);
    const expected = { key: target.key, token: target.token, url: liveUrl };
    expect(isCaptureFresh(expected)).toBe(true);
    liveUrl = "https://labs.agent-native.com/mail/settings";
    expect(isCaptureFresh(expected)).toBe(false);
  });

  it("reports truthful unsupported errors when desktop capture bridge is absent or target is unsupported", async () => {
    const unsupported: AppCaptureTarget = {
      key: "editor:blender",
      appId: "blender",
      appName: "Blender",
      kind: "unsupported",
      token: "blender:external",
      unsupportedReason: "Blender runs in its own window and cannot be captured here.",
    };
    expect(await captureAppTarget(unsupported)).toEqual({
      ok: false,
      code: "unsupported",
      message: "Blender runs in its own window and cannot be captured here.",
    });

    sourceMock.hasSource = false;
    expect(
      await captureAppTarget({
        key: "editor:drawdb",
        appId: "drawdb",
        appName: "drawDB",
        kind: "app-tab",
        token: "drawdb:open",
      }),
    ).toEqual({
      ok: false,
      code: "unsupported",
      message: "Screen capture requires the desktop app.",
    });
  });
});
