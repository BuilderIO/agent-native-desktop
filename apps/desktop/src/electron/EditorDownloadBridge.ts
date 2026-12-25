import type * as Electron from "electron";

export type EditorDownloadState = "completed" | "cancelled" | "interrupted";

interface EditorDownloadEventDetail {
  readonly url: string;
  readonly state: EditorDownloadState;
  readonly name?: string;
}

export interface EditorDownloadFrameLike {
  readonly url: string;
  isDestroyed?: () => boolean;
  executeJavaScript: (code: string) => Promise<unknown>;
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
  getSavePath?: () => string;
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

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function bareFileName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  if (
    !base ||
    base === "." ||
    base === ".." ||
    base.includes("/") ||
    base.includes("\\") ||
    hasControlChar(base)
  ) {
    return undefined;
  }
  return base;
}

export function formatEditorDownloadDispatchScript(detail: EditorDownloadEventDetail): string {
  // Never pass filesystem paths, folders, or file contents over IPC; only original blob URL,
  // state, and (on completion) the bare file name chosen in the Save dialog.
  const name = detail.state === "completed" ? bareFileName(detail.name) : undefined;
  const payload = name
    ? { url: detail.url, state: detail.state, name }
    : { url: detail.url, state: detail.state };
  const serialized = JSON.stringify(payload);
  return `window.dispatchEvent(new CustomEvent("agentNative.download", { detail: ${serialized} }));`;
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
  const forward = (item: EditorDownloadItemLike, webContents: EditorDownloadWebContentsLike) => {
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

    const initiatingFrame =
      frame && !frame.isDestroyed?.() && frameOriginKey(frame.url) === targetOriginKey
        ? frame
        : undefined;

    item.once("done", (_doneEvent, state) => {
      if (webContents.isDestroyed?.()) return;
      const name = state === "completed" ? bareFileName(item.getSavePath?.()) : undefined;

      if (initiatingFrame) {
        if (initiatingFrame.isDestroyed?.()) return;
        if (frameOriginKey(initiatingFrame.url) !== targetOriginKey) return;
        const script = formatEditorDownloadDispatchScript({
          url,
          state,
          ...(name ? { name } : {}),
        });
        void Promise.resolve(initiatingFrame.executeJavaScript(script)).catch(() => {
          // Frame may navigate or unmount between check and dispatch; ignore safely.
        });
        return;
      }

      const frames = webContents.mainFrame?.framesInSubtree;
      if (!frames || frames.length === 0) return;
      const matching = frames.filter(
        (candidate) =>
          !candidate.isDestroyed?.() && frameOriginKey(candidate.url) === targetOriginKey,
      );
      if (matching.length === 0) return;

      // Without a known initiating frame, never broadcast a saved file name to multiple siblings.
      const script = formatEditorDownloadDispatchScript({
        url,
        state,
        ...(matching.length === 1 && name ? { name } : {}),
      });
      for (const candidate of matching) {
        void Promise.resolve(candidate.executeJavaScript(script)).catch(() => {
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
    forward(item, webContents);
    // Electron attaches its Save As sheet to the owning window, and AppKit orders a hidden
    // window on screen to show it. A window kept out of sight cancels instead.
    const owner = webContents.isDestroyed?.() ? undefined : windowFor(webContents);
    if (owner && (!owner.isFocusable() || (!owner.isVisible() && !owner.isMinimized())))
      item.cancel();
  };

  const typedSession = session as EditorDownloadSessionLike;
  typedSession.on("will-download", handleWillDownload);
  return () => {
    typedSession.removeListener("will-download", handleWillDownload);
  };
}
