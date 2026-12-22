// oxlint-disable effecttsgo/global-timers -- Bounds an Electron capturePage call outside the Effect runtime.
// oxlint-disable effecttsgo/global-date -- Records capture timestamps for plain Electron IPC replies.
import * as Electron from "electron";
import { isBackgroundProof } from "./ElectronWindow.ts";

export type AppViewCaptureKind = "editor-frame" | "app-tab" | "t3-view" | "workspace-webview";

export type AppViewCaptureErrorCode =
  | "unsupported"
  | "unavailable"
  | "minimized"
  | "hidden"
  | "invalid-rect"
  | "empty"
  | "oversized"
  | "failed";

export type AppViewCaptureReply =
  | {
      readonly ok: true;
      readonly dataUrl: string;
      readonly mimeType: "image/png";
      readonly width: number;
      readonly height: number;
      readonly byteLength: number;
      readonly capturedAt: number;
    }
  | {
      readonly ok: false;
      readonly code: AppViewCaptureErrorCode;
      readonly message: string;
    };

export interface AppViewCaptureRequest {
  readonly kind: AppViewCaptureKind;
  readonly id?: string | undefined;
  readonly rect?: Electron.Rectangle | null | undefined;
  readonly guestWebContentsId?: number | undefined;
}

export interface AppViewCaptureSources {
  readonly appTab: (id: string, owner: Electron.WebContents) => Electron.WebContents | undefined;
  readonly t3View: (owner: Electron.WebContents) => Electron.WebContents | undefined;
}

const CAPTURE_TIMEOUT_MS = 8_000;
const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;
const TARGET_WIDTHS = [1600, 1200, 960, 720] as const;

function fail(code: AppViewCaptureErrorCode, message: string): AppViewCaptureReply {
  return { ok: false, code, message };
}

function clampOwnerRect(
  window: Electron.BrowserWindow,
  rect: Electron.Rectangle | null | undefined,
): Electron.Rectangle | undefined {
  if (!rect) return undefined;
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height)
  ) {
    return undefined;
  }
  const { width, height } = window.getContentBounds();
  if (!(width > 0 && height > 0)) return undefined;
  const zoom = window.webContents.getZoomFactor();
  if (!(Number.isFinite(zoom) && zoom > 0)) return undefined;
  const x = Math.max(0, Math.round(rect.x * zoom));
  const y = Math.max(0, Math.round(rect.y * zoom));
  const right = Math.min(width, Math.round((rect.x + rect.width) * zoom));
  const bottom = Math.min(height, Math.round((rect.y + rect.height) * zoom));
  const clampedWidth = right - x;
  const clampedHeight = bottom - y;
  if (!(clampedWidth >= 16 && clampedHeight >= 16)) return undefined;
  return { x, y, width: clampedWidth, height: clampedHeight };
}

async function captureWithTimeout(
  target: Pick<Electron.WebContents, "capturePage">,
  rect?: Electron.Rectangle,
): Promise<Electron.NativeImage> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      rect ? target.capturePage(rect) : target.capturePage(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Capture timed out.")), CAPTURE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function encodeCapturedImage(image: Electron.NativeImage): AppViewCaptureReply {
  if (!image || image.isEmpty()) {
    return fail("empty", "Could not capture a visible frame for this app.");
  }
  let candidate = image;
  let size = candidate.getSize();
  if (!(size.width > 0 && size.height > 0)) {
    return fail("empty", "Could not capture a visible frame for this app.");
  }
  if (size.width > TARGET_WIDTHS[0]) {
    candidate = candidate.resize({ width: TARGET_WIDTHS[0], quality: "better" });
    size = candidate.getSize();
  }
  let png = candidate.toPNG();
  if (png.byteLength === 0) {
    return fail("empty", "Could not encode a screenshot for this app.");
  }
  for (const maxWidth of TARGET_WIDTHS.slice(1)) {
    if (png.byteLength <= MAX_CAPTURE_BYTES || size.width <= maxWidth) break;
    candidate = candidate.resize({ width: maxWidth, quality: "better" });
    size = candidate.getSize();
    png = candidate.toPNG();
  }
  if (png.byteLength === 0 || !(size.width > 0 && size.height > 0)) {
    return fail("empty", "Could not encode a screenshot for this app.");
  }
  if (png.byteLength > MAX_CAPTURE_BYTES) {
    return fail("oversized", "The captured screenshot exceeded the attachment size limit.");
  }
  return {
    ok: true,
    dataUrl: `data:image/png;base64,${png.toString("base64")}`,
    mimeType: "image/png",
    width: size.width,
    height: size.height,
    byteLength: png.byteLength,
    capturedAt: Date.now(),
  };
}

export async function captureAppView(
  owner: Electron.WebContents | undefined,
  request: AppViewCaptureRequest,
  sources: AppViewCaptureSources,
): Promise<AppViewCaptureReply> {
  if (!owner || owner.isDestroyed()) {
    return fail("unavailable", "Window is no longer open.");
  }
  const window = Electron.BrowserWindow.fromWebContents(owner);
  if (!window || window.isDestroyed()) {
    return fail("unavailable", "Window is no longer open.");
  }
  if (window.isMinimized()) {
    return fail("minimized", "Restore the window to capture the active app.");
  }
  if (!window.isVisible() && !isBackgroundProof()) {
    return fail("hidden", "Show the window to capture the active app.");
  }

  let target: Electron.WebContents | undefined;
  let captureRect: Electron.Rectangle | undefined;

  switch (request.kind) {
    case "editor-frame": {
      captureRect = clampOwnerRect(window, request.rect);
      if (!captureRect) {
        return fail("invalid-rect", "The app view is not visible to capture.");
      }
      target = owner;
      break;
    }
    case "app-tab": {
      if (!request.id) {
        return fail("unavailable", "No active app tab to capture.");
      }
      target = sources.appTab(request.id, owner);
      if (!target || target.isDestroyed()) {
        return fail("unavailable", "The app tab is not visible to capture.");
      }
      break;
    }
    case "t3-view": {
      target = sources.t3View(owner);
      if (!target || target.isDestroyed()) {
        return fail("unavailable", "The embedded T3 view is not visible in this window.");
      }
      break;
    }
    case "workspace-webview": {
      if (
        typeof request.guestWebContentsId !== "number" ||
        !Number.isInteger(request.guestWebContentsId) ||
        request.guestWebContentsId <= 0
      ) {
        return fail("unavailable", "The app view is not ready to capture.");
      }
      const guest = Electron.webContents.fromId(request.guestWebContentsId);
      if (
        !guest ||
        guest.isDestroyed() ||
        guest.getType() !== "webview" ||
        guest.hostWebContents !== owner
      ) {
        return fail("unavailable", "The app view is no longer attached to this window.");
      }
      target = guest;
      break;
    }
    default:
      return fail("unsupported", "This app cannot be captured.");
  }

  try {
    const image = await captureWithTimeout(target, captureRect);
    if (owner.isDestroyed() || target.isDestroyed()) {
      return fail("unavailable", "The app closed during capture.");
    }
    return encodeCapturedImage(image);
  } catch {
    return fail("failed", "Could not capture the active app.");
  }
}
