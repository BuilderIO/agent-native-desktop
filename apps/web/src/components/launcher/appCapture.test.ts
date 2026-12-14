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

import {
  appCaptureForSend,
  bindAppCapture,
  captureAppTarget,
  capturedScreenToAttachment,
  clearBoundAppCaptures,
} from "./appCapture";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("appCapture", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sourceMock.hasSource = true;
    resetAppCaptureTargets();
    clearBoundAppCaptures();
  });

  afterEach(() => {
    resetAppCaptureTargets();
    clearBoundAppCaptures();
  });

  it("captures an app-tab target and decodes its PNG into a composer attachment", async () => {
    const target: AppCaptureTarget = {
      key: "editor:drawdb",
      appId: "drawdb",
      appName: "drawDB",
      kind: "app-tab",
      routeKind: "hosted",
      token: "drawdb:open",
      autoFallback: false,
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

    const result = await captureAppTarget(target);
    expect(sourceMock.source).toHaveBeenCalledWith({
      action: "captureView",
      captureKind: "app-tab",
      id: "drawdb",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      const attachment = capturedScreenToAttachment(result.screen);
      expect(attachment).not.toBeNull();
      expect(attachment?.mimeType).toBe("image/png");
      expect(attachment?.name).toBe("drawdb-screen.png");
      expect(attachment?.sizeBytes).toBeGreaterThan(0);
      expect(attachment?.file.type).toBe("image/png");
    }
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
      autoFallback: true,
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

  it("invalidates bound captures when the live target changes token or URL", () => {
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
    bindAppCapture("thread-1", {
      key: target.key,
      token: target.token,
      appId: target.appId,
      appName: target.appName,
      url: liveUrl,
      mode: "explicit",
    });

    expect(appCaptureForSend("thread-1")?.appId).toBe("mail");
    liveUrl = "https://labs.agent-native.com/mail/settings";
    expect(appCaptureForSend("thread-1")).toBeNull();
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
