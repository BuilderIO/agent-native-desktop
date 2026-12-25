import type * as Electron from "electron";

export type EditorDownloadState = "completed" | "cancelled" | "interrupted";

interface EditorDownloadEventDetail {
  readonly url: string;
  readonly state: EditorDownloadState;
}

export interface EditorDownloadFrameLike {
  readonly url: string;
  isDestroyed?: () => boolean;
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>;
}

export interface EditorDownloadWebContentsLike {
  isDestroyed?: () => boolean;
  readonly focusedFrame?: EditorDownloadFrameLike | null;
  readonly mainFrame?: {
    readonly framesInSubtree?: readonly EditorDownloadFrameLike[];
  };
}

export interface EditorDownloadItemLike {
  getURL: () => string;
  getMimeType?: () => string;
  cancel: () => void;
  once: (event: "done", listener: (_event: unknown, state: EditorDownloadState) => void) => unknown;
}

export interface EditorDownloadSessionLike {
  on: (
    event: "will-download",
    listener: (
      _event: unknown,
      item: EditorDownloadItemLike,
      webContents: EditorDownloadWebContentsLike,
    ) => void,
  ) => unknown;
  removeListener: (
    event: "will-download",
    listener: (
      _event: unknown,
      item: EditorDownloadItemLike,
      webContents: EditorDownloadWebContentsLike,
    ) => void,
  ) => unknown;
}

export interface EditorDownloadWindowLike {
  isFocusable: () => boolean;
  isVisible: () => boolean;
  isMinimized: () => boolean;
}

const ARTCRAFT_HOST_SUFFIX = ".artcraft.invalid";

/**
 * Extract the scheme+host key (`<protocol>//<host>`) for a `blob:` download URL
 * whose inner origin belongs to a packaged editor (`*.artcraft.invalid`).
 *
 * Uses `${protocol}//${host}` instead of `URL.origin` because WHATWG URL returns
 * `"null"` as `.origin` for custom Electron schemes like `t3code://` and `t3code-dev://`.
 */
export function parseEditorBlobOriginKey(downloadUrl: string): string | undefined {
  if (!downloadUrl.startsWith("blob:")) return undefined;
  let inner: URL;
  try {
    inner = new URL(downloadUrl.slice("blob:".length));
  } catch {
    return undefined;
  }
  if (!inner.hostname.toLowerCase().endsWith(ARTCRAFT_HOST_SUFFIX)) {
    return undefined;
  }
  if (!inner.protocol || !inner.host) return undefined;
  return `${inner.protocol.toLowerCase()}//${inner.host.toLowerCase()}`;
}

function frameOriginKey(frameUrl: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(frameUrl);
  } catch {
    return undefined;
  }
  if (!parsed.protocol || !parsed.host) return undefined;
  return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}`;
}

export function formatEditorDownloadDispatchScript(detail: EditorDownloadEventDetail): string {
  // Never pass filesystem paths or file contents over IPC; only original blob URL + state.
  const serialized = JSON.stringify({
    url: detail.url,
    state: detail.state,
  });
  return `window.dispatchEvent(new CustomEvent("agentNative.download", { detail: ${serialized} }));`;
}

const PENDING_OPEN_ATTR = "data-agent-native-pending-open";

export function formatPendingOpenProbeScript(url: string): string {
  return `document.documentElement.getAttribute(${JSON.stringify(PENDING_OPEN_ATTR)}) === ${JSON.stringify(url)}`;
}

/**
 * Forward Electron `will-download` completion (`completed` | `cancelled` | `interrupted`)
 * for packaged editor `blob:` downloads (`*.artcraft.invalid`) back to the matching
 * editor frame. Excalidraw image exports also work on the hosted board and
 * receive only the format and result, never the blob URL.
 */
export function attachEditorDownloadBridge(
  session: Electron.Session | EditorDownloadSessionLike,
  windowFor: (
    webContents: EditorDownloadWebContentsLike,
  ) => EditorDownloadWindowLike | null | undefined,
): () => void {
  const forward = (
    item: EditorDownloadItemLike,
    webContents: EditorDownloadWebContentsLike,
    userGesture: boolean,
  ) => {
    const url = item.getURL();
    if (!url.startsWith("blob:") || webContents.isDestroyed?.()) return;

    // Image exports are distinct from document saves. Only the initiating
    // drawing gets the result, without sharing a blob URL with the hosted page.
    const frame = webContents.focusedFrame;
    const source = frame && !frame.isDestroyed?.() ? frame.url : undefined;
    if (
      frame &&
      source &&
      (source === "https://excalidraw.com/" ||
        /^[a-z][a-z0-9+.-]*:\/\/excalidraw\.artcraft\.invalid\/$/.test(source)) &&
      url.startsWith("blob:" + source)
    ) {
      const mime = item.getMimeType?.();
      const format = mime === "image/png" ? "PNG" : mime === "image/svg+xml" ? "SVG" : null;
      if (format) {
        item.once("done", (_event, state) => {
          if (webContents.isDestroyed?.() || frame.isDestroyed?.() || frame.url !== source) return;
          const detail = JSON.stringify({ format, state });
          void frame
            .executeJavaScript(
              `window.dispatchEvent(new CustomEvent("agentNative.imageExport", {detail: ${detail}}));`,
            )
            .catch(() => {
              // The originating guest may have closed during dispatch.
            });
        });
        return;
      }
    }
    const targetOriginKey = parseEditorBlobOriginKey(url);
    if (!targetOriginKey) return;

    item.once("done", (_doneEvent, state) => {
      if (webContents.isDestroyed?.()) return;
      const frames = webContents.mainFrame?.framesInSubtree;
      if (!frames || frames.length === 0) return;

      const script = formatEditorDownloadDispatchScript({ url, state });
      const probe = formatPendingOpenProbeScript(url);
      for (const frame of frames) {
        if (frame.isDestroyed?.()) continue;
        if (frameOriginKey(frame.url) !== targetOriginKey) continue;
        if (!userGesture) {
          void Promise.resolve(frame.executeJavaScript(script, false)).catch(() => {
            // Frame may navigate or unmount between check and dispatch; ignore safely.
          });
          continue;
        }
        // Only grant a user gesture when this frame actually holds a deferred file-open
        // request waiting on this exact download URL. Ordinary downloads get none.
        void Promise.resolve(frame.executeJavaScript(probe, false))
          .then((held) => {
            if (
              webContents.isDestroyed?.() ||
              frame.isDestroyed?.() ||
              frameOriginKey(frame.url) !== targetOriginKey
            )
              return;
            return frame.executeJavaScript(script, held === true);
          })
          .catch(() => {
            // Frame may navigate or unmount between check and dispatch; ignore safely.
          });
      }
    });
  };

  const handleWillDownload = (
    _event: unknown,
    item: EditorDownloadItemLike,
    webContents: EditorDownloadWebContentsLike,
  ) => {
    // Electron attaches its Save As sheet to the owning window, and AppKit orders a hidden
    // window on screen to show it. A window kept out of sight cancels instead.
    const owner = webContents.isDestroyed?.() ? undefined : windowFor(webContents);
    const hidden = Boolean(
      owner && (!owner.isFocusable() || (!owner.isVisible() && !owner.isMinimized())),
    );
    forward(item, webContents, !hidden);
    if (hidden) item.cancel();
  };

  const typedSession = session as EditorDownloadSessionLike;
  typedSession.on("will-download", handleWillDownload);
  return () => {
    typedSession.removeListener("will-download", handleWillDownload);
  };
}
