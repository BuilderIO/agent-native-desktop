import {
  currentAppCaptureTarget,
  type AppCaptureRouteKind,
  type AppCaptureTarget,
} from "@agent-native/shell";
import type {
  DesktopAppViewCaptureReply,
  DesktopAppViewCaptureRequest,
  DesktopBridge,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { hasSource, source, type AppViewCaptureErrorCode } from "./sourceClient";

function desktopCaptureBridge(): DesktopBridge["captureAppView"] | undefined {
  return (globalThis as typeof globalThis & { desktopBridge?: Partial<DesktopBridge> })
    .desktopBridge?.captureAppView;
}

export function hasAppCaptureBridge(): boolean {
  return typeof desktopCaptureBridge() === "function" || hasSource;
}

export interface CapturedAppScreen {
  readonly key: string;
  readonly token: string;
  readonly appId: string;
  readonly appName: string;
  readonly routeKind?: AppCaptureRouteKind | undefined;
  readonly url: string;
  readonly dataUrl: string;
  readonly mimeType: "image/png";
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
  readonly capturedAt: number;
}

export type CaptureAppScreenErrorCode = AppViewCaptureErrorCode | "stale" | "occluded";

export type CaptureAppScreenResult =
  | { readonly ok: true; readonly screen: CapturedAppScreen }
  | { readonly ok: false; readonly code: CaptureAppScreenErrorCode; readonly message: string };

interface CaptureRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function resolveTargetUrl(target: AppCaptureTarget): string {
  try {
    return target.getUrl?.() ?? target.url ?? "";
  } catch {
    return target.url ?? "";
  }
}

function rectsOverlap(a: CaptureRect, b: DOMRect): boolean {
  if (!(b.width > 0 && b.height > 0)) return false;
  return a.x < b.right && a.x + a.width > b.left && a.y < b.bottom && a.y + a.height > b.top;
}

function isOccludedByModal(element: HTMLElement, rect: CaptureRect): boolean {
  if (typeof document === "undefined") return false;
  const overlays = document.querySelectorAll<HTMLElement>(
    '[aria-modal="true"], [role="alertdialog"], [role="dialog"]',
  );
  for (const overlay of overlays) {
    if (overlay === element || overlay.contains(element) || element.contains(overlay)) continue;
    const style = window.getComputedStyle(overlay);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      continue;
    }
    if (rectsOverlap(rect, overlay.getBoundingClientRect())) {
      return true;
    }
  }
  return false;
}

function computeVisibleElementRect(element: HTMLElement | null):
  | { readonly ok: true; readonly rect: CaptureRect }
  | {
      readonly ok: false;
      readonly code: "hidden" | "occluded" | "invalid-rect";
      readonly message: string;
    } {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return {
      ok: false,
      code: "hidden",
      message: m(msg("The app view is not visible to capture.")),
    };
  }
  if (document.visibilityState !== "visible") {
    return {
      ok: false,
      code: "hidden",
      message: m(msg("Show the window to capture the active app.")),
    };
  }
  if (!element || !element.isConnected) {
    return {
      ok: false,
      code: "invalid-rect",
      message: m(msg("The app view is not visible to capture.")),
    };
  }
  const raw = element.getBoundingClientRect();
  const left = Math.max(0, raw.left);
  const top = Math.max(0, raw.top);
  const right = Math.min(window.innerWidth, raw.right);
  const bottom = Math.min(window.innerHeight, raw.bottom);
  const width = right - left;
  const height = bottom - top;
  if (!(width >= 16 && height >= 16)) {
    return {
      ok: false,
      code: "invalid-rect",
      message: m(msg("The app view is not visible to capture.")),
    };
  }
  const rect = { x: left, y: top, width, height };
  if (isOccludedByModal(element, rect)) {
    return {
      ok: false,
      code: "occluded",
      message: m(msg("Close the open dialog before capturing the app.")),
    };
  }
  return { ok: true, rect };
}

export function isCaptureFresh(
  expected: Pick<CapturedAppScreen, "key" | "token" | "url">,
): boolean {
  const live = currentAppCaptureTarget(expected.key);
  if (!live || live.kind === "unsupported") return false;
  if (live.token !== expected.token) return false;
  return resolveTargetUrl(live) === expected.url;
}

export async function captureAppTarget(target: AppCaptureTarget): Promise<CaptureAppScreenResult> {
  const directCapture = desktopCaptureBridge();
  if (!directCapture && !hasSource) {
    return {
      ok: false,
      code: "unsupported",
      message: m(msg("Screen capture requires the desktop app.")),
    };
  }
  if (target.kind === "unsupported") {
    return {
      ok: false,
      code: "unsupported",
      message: target.unsupportedReason ?? m(msg("This app cannot be captured.")),
    };
  }

  const expectedKey = target.key;
  const expectedToken = target.token;
  const expectedUrl = resolveTargetUrl(target);

  let captureRequest: DesktopAppViewCaptureRequest;
  switch (target.kind) {
    case "editor-frame": {
      const bounds = computeVisibleElementRect(target.getElement?.() ?? null);
      if (!bounds.ok) return bounds;
      captureRequest = {
        kind: "editor-frame",
        id: target.appId,
        rect: bounds.rect,
      };
      break;
    }
    case "app-tab": {
      captureRequest = {
        kind: "app-tab",
        id: target.appId,
      };
      break;
    }
    case "t3-view": {
      captureRequest = {
        kind: "t3-view",
        id: "t3",
      };
      break;
    }
    case "workspace-webview": {
      let guestWebContentsId: number | null = null;
      try {
        guestWebContentsId = target.getGuestWebContentsId?.() ?? null;
      } catch {
        guestWebContentsId = null;
      }
      if (
        guestWebContentsId === null ||
        !Number.isInteger(guestWebContentsId) ||
        guestWebContentsId <= 0
      ) {
        return {
          ok: false,
          code: "unavailable",
          message: m(msg("Wait for the app to finish loading before capturing.")),
        };
      }
      captureRequest = {
        kind: "workspace-webview",
        id: target.appId,
        guestWebContentsId,
      };
      break;
    }
  }

  let captured: DesktopAppViewCaptureReply | undefined;
  try {
    if (directCapture) {
      captured = await directCapture(captureRequest);
    } else {
      const reply = await source({
        action: "captureView",
        captureKind: captureRequest.kind,
        ...(captureRequest.id !== undefined ? { id: captureRequest.id } : {}),
        ...(captureRequest.rect !== undefined ? { rect: captureRequest.rect } : {}),
        ...(captureRequest.guestWebContentsId !== undefined
          ? { guestWebContentsId: captureRequest.guestWebContentsId }
          : {}),
      });
      captured = reply.capture;
    }
  } catch {
    return {
      ok: false,
      code: "failed",
      message: m(msg("Could not capture the active app.")),
    };
  }

  // Revalidate after IPC round-trip so switching tabs, reloading, or changing editions never leaks stale pixels.
  if (!isCaptureFresh({ key: expectedKey, token: expectedToken, url: expectedUrl })) {
    return {
      ok: false,
      code: "stale",
      message: m(msg("The app view changed during capture.")),
    };
  }

  if (!captured) {
    return {
      ok: false,
      code: "failed",
      message: m(msg("Could not capture the active app.")),
    };
  }
  if (!captured.ok) {
    return {
      ok: false,
      code: captured.code,
      message: captured.message,
    };
  }

  return {
    ok: true,
    screen: {
      key: expectedKey,
      token: expectedToken,
      appId: target.appId,
      appName: target.appName,
      routeKind: target.routeKind,
      url: expectedUrl,
      dataUrl: captured.dataUrl,
      mimeType: captured.mimeType,
      width: captured.width,
      height: captured.height,
      byteLength: captured.byteLength,
      capturedAt: captured.capturedAt,
    },
  };
}
