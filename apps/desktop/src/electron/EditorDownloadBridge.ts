import type * as Electron from "electron";

export type EditorDownloadState = "completed" | "cancelled" | "interrupted";

interface EditorDownloadEventDetail {
  readonly url: string;
  readonly state: EditorDownloadState;
}

export interface EditorDownloadFrameLike {
  readonly url: string;
  isDestroyed?: () => boolean;
  executeJavaScript: (code: string) => Promise<unknown>;
}

export interface EditorDownloadWebContentsLike {
  isDestroyed?: () => boolean;
  readonly mainFrame?: {
    readonly framesInSubtree?: readonly EditorDownloadFrameLike[];
  };
}

export interface EditorDownloadItemLike {
  getURL: () => string;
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

/**
 * Forward Electron `will-download` completion (`completed` | `cancelled` | `interrupted`)
 * for packaged editor `blob:` downloads (`*.artcraft.invalid`) back to the matching
 * editor frame via `window.dispatchEvent(new CustomEvent("agentNative.download", ...))`.
 */
export function attachEditorDownloadBridge(
  session: Electron.Session | EditorDownloadSessionLike,
): () => void {
  const handleWillDownload = (
    _event: unknown,
    item: EditorDownloadItemLike,
    webContents: EditorDownloadWebContentsLike,
  ) => {
    const url = item.getURL();
    const targetOriginKey = parseEditorBlobOriginKey(url);
    if (!targetOriginKey) return;

    item.once("done", (_doneEvent, state) => {
      if (webContents.isDestroyed?.()) return;
      const frames = webContents.mainFrame?.framesInSubtree;
      if (!frames || frames.length === 0) return;

      const script = formatEditorDownloadDispatchScript({ url, state });
      for (const frame of frames) {
        if (frame.isDestroyed?.()) continue;
        if (frameOriginKey(frame.url) !== targetOriginKey) continue;
        void Promise.resolve(frame.executeJavaScript(script)).catch(() => {
          // Frame may navigate or unmount between check and dispatch; ignore safely.
        });
      }
    });
  };

  const typedSession = session as EditorDownloadSessionLike;
  typedSession.on("will-download", handleWillDownload);
  return () => {
    typedSession.removeListener("will-download", handleWillDownload);
  };
}
