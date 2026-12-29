// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Electron requires a private staged download path synchronously during will-download, and the focus wait runs outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type * as Electron from "electron";
import { isConfirmingUnsavedEditors, watchPendingSave } from "../window/UnsavedEditors.ts";
import { SELF_MANAGED_SAVE_EDITORS } from "./EditorSaveGuest.ts";
import {
  cleanOldStagedFiles,
  publishStagedFile,
  STAGED_SAVE_WRITE_ERROR,
} from "./StagedSaveFiles.ts";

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
  getFilename?: () => string;
  getSavePath?: () => string;
  getMimeType?: () => string;
  getReceivedBytes?: () => number;
  getTotalBytes?: () => number;
  setSavePath?: (path: string) => void;
  cancel: () => void;
  once: (event: "done", listener: (_event: unknown, state: EditorDownloadState) => void) => unknown;
}

export interface EditorDownloadSessionLike {
  readonly storagePath?: string | null;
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
  isDestroyed?: () => boolean;
  isFocused?: () => boolean;
  flashFrame?: (flag: boolean) => void;
}

export interface EditorDownloadBridgeDeps {
  readonly stageRoot?: string;
  readonly showSaveDialog?: (
    window: EditorDownloadWindowLike | undefined,
    options: Electron.SaveDialogOptions,
  ) => Promise<Electron.SaveDialogReturnValue>;
  readonly showErrorBox?: (title: string, content: string) => void;
  readonly publish?: (stage: string, target: string) => Promise<string | undefined>;
}

const ARTCRAFT_HOST_SUFFIX = ".artcraft.invalid";

/**
 * Extracts `<protocol>//<host>` for a `blob:` URL belonging to a packaged editor
 * (`*.artcraft.invalid`), working around custom Electron schemes whose `.origin` is `"null"`.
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

function editorIdFromOriginKey(originKey: string): string | undefined {
  let host: string;
  try {
    host = new URL(originKey).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  if (!host.endsWith(ARTCRAFT_HOST_SUFFIX)) return undefined;
  return host.slice(0, -ARTCRAFT_HOST_SUFFIX.length) || undefined;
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
  const name = detail.state === "completed" ? bareFileName(detail.name) : undefined;
  // Returns true only when the guest recognized this blob URL and called event.preventDefault().
  const serialized = JSON.stringify({
    url: detail.url,
    state: detail.state,
    ...(name ? { name } : {}),
  });
  return `!window.dispatchEvent(new CustomEvent("agentNative.download", { cancelable: true, detail: ${serialized} }));`;
}

async function defaultShowSaveDialog(
  owner: EditorDownloadWindowLike | undefined,
  options: Electron.SaveDialogOptions,
): Promise<Electron.SaveDialogReturnValue> {
  const { dialog } = await import("electron");
  return owner
    ? dialog.showSaveDialog(owner as unknown as Electron.BrowserWindow, options)
    : dialog.showSaveDialog(options);
}

async function defaultShowErrorBox(title: string, content: string) {
  const { dialog } = await import("electron");
  dialog.showErrorBox(title, content);
}

/**
 * Waits until the window is focused, or `"closed"` once it closes or its work is discarded. macOS
 * sends no `focus` event when an attached sheet closes, so the state is polled too. It does send one
 * when the app comes back with a sheet still up. A Save window requested then never appears or
 * answers, so the event alone isn't enough. Saves stay queued while the person answers a question
 * about this window's unsaved work. The Dock icon bounces or the taskbar button flashes meanwhile,
 * since the Save window can't show yet.
 */
function waitForWindowFocus(
  owner: EditorDownloadWindowLike,
  discarded: AbortSignal,
): Promise<"focused" | "closed"> {
  if (discarded.aborted || owner.isDestroyed?.()) return Promise.resolve("closed");
  if (typeof owner.isFocused !== "function") return Promise.resolve("focused");
  const confirming = () => isConfirmingUnsavedEditors(owner as unknown as Electron.BrowserWindow);
  if (owner.isFocused() && !confirming()) return Promise.resolve("focused");
  const emitter = owner as {
    on?: (event: string, listener: () => void) => unknown;
    removeListener?: (event: string, listener: () => void) => unknown;
  };
  if (typeof emitter.on !== "function") return Promise.resolve("focused");
  return new Promise((resolve) => {
    const check = () => {
      if (owner.isDestroyed?.()) done("closed");
      else if (!confirming() && owner.isFocused?.()) done("focused");
    };
    const timer = setInterval(check, 200);
    const done = (outcome: "focused" | "closed") => {
      clearInterval(timer);
      if (!owner.isDestroyed?.()) owner.flashFrame?.(false);
      emitter.removeListener?.("focus", check);
      emitter.removeListener?.("closed", onClosed);
      discarded.removeEventListener("abort", onClosed);
      resolve(outcome);
    };
    const onClosed = () => done("closed");
    emitter.on!("focus", check);
    emitter.on!("closed", onClosed);
    discarded.addEventListener("abort", onClosed);
    if (!owner.isFocused?.()) owner.flashFrame?.(true);
  });
}

/**
 * Forwards Electron `will-download` results for packaged editor `blob:` downloads (`*.artcraft.invalid`)
 * back to the matching frame, staging bytes privately first so an open file panel cannot drop the Save sheet.
 */
export function attachEditorDownloadBridge(
  session: Electron.Session | EditorDownloadSessionLike,
  windowFor: (
    webContents: EditorDownloadWebContentsLike,
  ) => EditorDownloadWindowLike | null | undefined,
  deps?: EditorDownloadBridgeDeps,
): () => void {
  const activeStages = new Set<string>();
  const windowQueues = new WeakMap<EditorDownloadWindowLike, Promise<void>>();
  const publish = deps?.publish ?? publishStagedFile;
  const showSaveDialog = deps?.showSaveDialog ?? defaultShowSaveDialog;
  const reportError = (title: string, message: string) => {
    if (deps?.showErrorBox) {
      deps.showErrorBox(title, message);
      return;
    }
    void defaultShowErrorBox(title, message).catch(() => {});
  };

  const enqueueWindowSave = (
    owner: EditorDownloadWindowLike | undefined,
    task: () => Promise<void>,
  ): Promise<void> => {
    if (!owner) return task();
    const prev = windowQueues.get(owner) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    windowQueues.set(owner, next);
    void next.finally(() => {
      if (windowQueues.get(owner) === next) windowQueues.delete(owner);
    });
    return next;
  };

  const handleExcalidrawExport = (
    item: EditorDownloadItemLike,
    webContents: EditorDownloadWebContentsLike,
    url: string,
  ): boolean => {
    // Image exports are distinct from document saves. Only the initiating
    // drawing gets the result, without sharing a blob URL with the hosted page.
    const frame = webContents.focusedFrame;
    const source = frame && !frame.isDestroyed?.() ? frame.url : undefined;
    if (
      !frame ||
      !source ||
      (source !== "https://excalidraw.com/" &&
        !/^[a-z][a-z0-9+.-]*:\/\/excalidraw\.artcraft\.invalid\/$/.test(source)) ||
      !url.startsWith("blob:" + source)
    ) {
      return false;
    }
    const mime = item.getMimeType?.();
    const format = mime === "image/png" ? "PNG" : mime === "image/svg+xml" ? "SVG" : null;
    if (!format) return false;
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
    return true;
  };

  const handleWillDownload = (
    _event: unknown,
    item: EditorDownloadItemLike,
    webContents: EditorDownloadWebContentsLike,
  ) => {
    const url = item.getURL();
    if (!url.startsWith("blob:") || webContents.isDestroyed?.()) return;
    const owner = windowFor(webContents) ?? undefined;
    const concealed =
      !!owner && (!owner.isFocusable() || (!owner.isVisible() && !owner.isMinimized()));

    if (handleExcalidrawExport(item, webContents, url)) {
      if (concealed) item.cancel();
      return;
    }

    const targetOriginKey = parseEditorBlobOriginKey(url);
    if (!targetOriginKey) {
      if (concealed) item.cancel();
      return;
    }

    const focused = webContents.focusedFrame;
    const matches = (frame: EditorDownloadFrameLike) =>
      !frame.isDestroyed?.() && frameOriginKey(frame.url) === targetOriginKey;
    const recipients =
      focused && matches(focused)
        ? [focused]
        : (webContents.mainFrame?.framesInSubtree ?? []).filter(matches);
    const dispatchDownload = async (
      detail: EditorDownloadEventDetail,
    ): Promise<"handled" | "delivered" | "missing"> => {
      if (webContents.isDestroyed?.()) return "missing";
      // Never send a file name to siblings, even if all but one closed during Save As.
      const script = formatEditorDownloadDispatchScript(
        recipients.length === 1 ? detail : { url: detail.url, state: detail.state },
      );
      let outcome: "handled" | "delivered" | "missing" = "missing";
      for (const frame of recipients) {
        if (!matches(frame)) continue;
        try {
          const result = await frame.executeJavaScript(script);
          if (result === true) outcome = "handled";
          else if (outcome === "missing") outcome = "delivered";
        } catch {
          // Frame may navigate or unmount between check and dispatch; ignore safely.
        }
      }
      return outcome;
    };

    if (concealed) {
      item.once("done", (_doneEvent, state) => {
        void dispatchDownload({ url, state });
      });
      item.cancel();
      return;
    }

    const typedSession = session as EditorDownloadSessionLike;
    const stageRoot =
      deps?.stageRoot ??
      (typedSession.storagePath
        ? NodePath.join(typedSession.storagePath, "Editor Saves")
        : undefined);

    if (typeof item.setSavePath !== "function" || !stageRoot) {
      item.once("done", (_doneEvent, state) => {
        const name = state === "completed" ? bareFileName(item.getSavePath?.()) : undefined;
        void dispatchDownload({ url, state, ...(name ? { name } : {}) });
      });
      return;
    }

    const rawName = item.getFilename?.() || "untitled";
    const suggestedName = NodePath.basename(rawName) || "untitled";
    const extension = NodePath.extname(suggestedName).slice(1).toLowerCase();
    const stagePath = NodePath.join(stageRoot, ".save-" + NodeCrypto.randomUUID());

    try {
      NodeFS.mkdirSync(stageRoot, { recursive: true, mode: 0o700 });
      item.setSavePath(stagePath);
    } catch {
      item.cancel();
      reportError("Could not save the file", STAGED_SAVE_WRITE_ERROR);
      void dispatchDownload({ url, state: "interrupted" });
      return;
    }

    activeStages.add(stagePath);
    const discarded = new AbortController();
    const stopWatching = owner
      ? watchPendingSave(owner as unknown as Electron.BrowserWindow, suggestedName, () =>
          discarded.abort(),
        )
      : undefined;

    const releaseWatch = () => {
      activeStages.delete(stagePath);
      stopWatching?.();
    };

    const downloaded = new Promise<EditorDownloadState>((resolve) => {
      item.once("done", (_doneEvent, state) => resolve(state));
    });

    // A discarded save, or one whose window is gone, must not interrupt quitting with an error box.
    const reportDownloadError = (title: string, message: string) => {
      if (!discarded.signal.aborted && !owner?.isDestroyed?.()) reportError(title, message);
    };

    // Claim the window queue slot at will-download so an older large save never overtakes a newer small save.
    void enqueueWindowSave(owner, async () => {
      try {
        const state = await downloaded;
        if (state !== "completed") {
          if (state === "cancelled") {
            await NodeFSP.unlink(stagePath).catch(() => {});
          } else {
            reportDownloadError(
              "Could not save the file",
              "The download was interrupted. Try saving again.",
            );
          }
          await dispatchDownload({ url, state });
          return;
        }

        try {
          const info = await NodeFSP.stat(stagePath);
          const received = item.getReceivedBytes?.() ?? info.size;
          const total = item.getTotalBytes?.() ?? info.size;
          await cleanOldStagedFiles(stageRoot, info.mtimeMs, activeStages).catch(() => {});
          if (info.size <= 0 || (total > 0 && (received !== total || info.size !== received))) {
            reportDownloadError(
              "Could not save the file",
              "The app produced an empty or incomplete file. Try saving again.",
            );
            await dispatchDownload({ url, state: "interrupted" });
            return;
          }
        } catch {
          reportDownloadError("Could not save the file", STAGED_SAVE_WRITE_ERROR);
          await dispatchDownload({ url, state: "interrupted" });
          return;
        }

        if (owner) {
          const focusState = await waitForWindowFocus(owner, discarded.signal);
          if (focusState === "closed" || owner.isDestroyed?.()) {
            // Keep the staged file on disk on quit, window close or discard. A window can still stay
            // open after a discard, so its editor learns that nothing was saved.
            if (discarded.signal.aborted && !owner.isDestroyed?.()) {
              void dispatchDownload({ url, state: "cancelled" });
            }
            return;
          }
        }
        const options: Electron.SaveDialogOptions = {
          defaultPath: suggestedName,
          ...(extension
            ? { filters: [{ name: extension.toUpperCase(), extensions: [extension] }] }
            : {}),
        };
        const result = await showSaveDialog(owner, options);
        if (result.canceled || !result.filePath) {
          const delivery = await dispatchDownload({
            url,
            state: "cancelled",
          });
          const editorId = editorIdFromOriginKey(targetOriginKey);
          const selfManaged = !!editorId && SELF_MANAGED_SAVE_EDITORS.has(editorId);
          if (delivery === "handled" || (delivery === "delivered" && selfManaged)) {
            await NodeFSP.unlink(stagePath).catch(() => {});
          } else if (delivery === "missing") {
            reportDownloadError("Could not save the file", `“${suggestedName}” wasn't saved.`);
          }
          // When delivery === "delivered" for a reloaded non-self-managed editor, keep the stage
          // without popping an error box because the person pressed Cancel.
          return;
        }
        let problem: string | undefined;
        try {
          problem = await publish(stagePath, result.filePath);
        } catch {
          problem = STAGED_SAVE_WRITE_ERROR;
        }
        if (problem) {
          // Keep the staged file on failed move or full disk so the user can save again.
          // The person already chose where it goes, so they hear about it even if the window closed.
          if (!discarded.signal.aborted) reportError("Could not save the file", problem);
          await dispatchDownload({
            url,
            state: "interrupted",
          });
          return;
        }
        await NodeFSP.unlink(stagePath).catch(() => {});
        await dispatchDownload({
          url,
          state: "completed",
          name: result.filePath,
        });
      } catch {
        // Keep the staged file on unexpected dialog or publish failure.
        reportDownloadError("Could not save the file", STAGED_SAVE_WRITE_ERROR);
        await dispatchDownload({
          url,
          state: "interrupted",
        });
      } finally {
        releaseWatch();
      }
    });
  };

  const typedSession = session as EditorDownloadSessionLike;
  typedSession.on("will-download", handleWillDownload);
  return () => {
    typedSession.removeListener("will-download", handleWillDownload);
  };
}
