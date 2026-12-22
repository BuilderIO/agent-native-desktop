import * as DateTime from "effect/DateTime";
// oxlint-disable effecttsgo/node-builtin-import -- Isolated host-backed preview WebContentsView manager for the Store T3 guest.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as Electron from "electron";
import { attachAppView } from "../window/WorkspaceAppShortcuts.ts";

import { webPreferences } from "./LocalTab.ts";
import {
  isValidRect,
  isValidTabKey,
  sanitizePickedElement,
  sanitizePreviewPageUrl,
  T3_GUEST_PREVIEW_CAPABILITY,
  clampChildBounds,
  t3GuestPreviewBounds,
  t3GuestPreviewClose,
  t3GuestPreviewEventChannel,
  t3GuestPreviewHistory,
  t3GuestPreviewNavigate,
  t3GuestPreviewOpen,
  t3GuestPreviewPickCancel,
  t3GuestPreviewPickStart,
  t3GuestPreviewReload,
  t3GuestPreviewStop,
  t3PreviewChildCancelled,
  t3PreviewChildCancelPick,
  t3PreviewChildPicked,
  t3PreviewChildStartPick,
  type T3GuestPickedElement,
  type T3GuestPreviewEvent,
  type T3GuestPreviewRect,
  type T3GuestPreviewTabState,
  validatePreviewUrl,
} from "./T3GuestPreviewContract.ts";

export const hostCapabilities = [T3_GUEST_PREVIEW_CAPABILITY] as const;

const MAX_PREVIEW_TABS = 8;
let nextPreviewPartition = 0;

interface PendingPick {
  readonly requestId: string;
  readonly resolve: (value: T3GuestPickedElement | null) => void;
}

interface PreviewEntry {
  readonly tabKey: string;
  readonly view: Electron.WebContentsView;
  attachedWindow: Electron.BrowserWindow | undefined;
  state: T3GuestPreviewTabState;
  pendingPick: PendingPick | undefined;
}

export function createT3GuestPreview() {
  let boundGuest:
    | {
        readonly contents: Electron.WebContents;
        readonly origin: string;
      }
    | undefined;
  let hostLayout:
    | {
        readonly window: Electron.BrowserWindow;
        readonly guestBounds: Electron.Rectangle;
      }
    | undefined;
  let activeTabKey: string | undefined;
  let activeSlotRect: T3GuestPreviewRect | null = null;
  let disposed = false;

  const entries = new Map<string, PreviewEntry>();
  const entryByWebContentsId = new Map<number, PreviewEntry>();

  function isAuthorized(event: Electron.IpcMainInvokeEvent): boolean {
    if (disposed || !boundGuest || boundGuest.contents.isDestroyed()) return false;
    if (event.sender !== boundGuest.contents) return false;
    const frameUrl = event.senderFrame?.url ?? "";
    return frameUrl === boundGuest.origin || frameUrl.startsWith(boundGuest.origin + "/");
  }

  function emit(event: T3GuestPreviewEvent) {
    if (!boundGuest || boundGuest.contents.isDestroyed()) return;
    boundGuest.contents.send(t3GuestPreviewEventChannel, event);
  }

  function cancelPick(entry: PreviewEntry) {
    const pending = entry.pendingPick;
    entry.pendingPick = undefined;
    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.send(t3PreviewChildCancelPick);
    }
    pending?.resolve(null);
  }

  function detachEntry(entry: PreviewEntry) {
    if (entry.attachedWindow && !entry.attachedWindow.isDestroyed()) {
      entry.attachedWindow.contentView.removeChildView(entry.view);
    }
    entry.attachedWindow = undefined;
  }

  function destroyEntry(entry: PreviewEntry, notify = true) {
    cancelPick(entry);
    detachEntry(entry);
    entries.delete(entry.tabKey);
    const wc = entry.view.webContents;
    entryByWebContentsId.delete(wc.id);
    if (!wc.isDestroyed()) {
      wc.close({ waitForBeforeUnload: false });
    }
    if (activeTabKey === entry.tabKey) {
      activeTabKey = undefined;
      activeSlotRect = null;
    }
    if (notify) emit({ type: "closed", tabKey: entry.tabKey });
  }

  function updateEntryState(entry: PreviewEntry, patch: Partial<T3GuestPreviewTabState>) {
    const wc = entry.view.webContents;
    const currentUrl = wc.isDestroyed() ? entry.state.url : wc.getURL() || entry.state.url;
    const currentTitle = wc.isDestroyed() ? entry.state.title : wc.getTitle() || entry.state.title;
    entry.state = {
      ...entry.state,
      ...patch,
      url: patch.url ?? (sanitizePreviewPageUrl(currentUrl) || entry.state.url),
      title:
        patch.title !== undefined ? patch.title : currentTitle ? currentTitle.slice(0, 120) : null,
      canGoBack: wc.isDestroyed() ? false : wc.navigationHistory.canGoBack(),
      canGoForward: wc.isDestroyed() ? false : wc.navigationHistory.canGoForward(),
    };
    emit({ type: "state", state: entry.state });
  }

  function syncPlacement() {
    for (const entry of entries.values()) {
      const shouldShow =
        !disposed &&
        entry.tabKey === activeTabKey &&
        activeSlotRect !== null &&
        hostLayout !== undefined &&
        !hostLayout.window.isDestroyed() &&
        !entry.view.webContents.isDestroyed();
      if (!shouldShow || !hostLayout || !activeSlotRect) {
        if (entry.pendingPick) cancelPick(entry);
        detachEntry(entry);
        continue;
      }
      const zoom =
        boundGuest && !boundGuest.contents.isDestroyed() ? boundGuest.contents.getZoomFactor() : 1;
      const bounds = clampChildBounds(hostLayout.guestBounds, activeSlotRect, zoom);
      if (!bounds) {
        if (entry.pendingPick) cancelPick(entry);
        detachEntry(entry);
        continue;
      }
      if (entry.attachedWindow !== hostLayout.window) {
        detachEntry(entry);
        attachAppView(hostLayout.window, entry.view);
        entry.attachedWindow = hostLayout.window;
      }
      entry.view.setBounds(bounds);
    }
  }

  function createEntry(tabKey: string, initialUrl: string): PreviewEntry {
    if (entries.size >= MAX_PREVIEW_TABS) {
      const oldest = entries.values().find((item) => item.tabKey !== activeTabKey);
      if (oldest) destroyEntry(oldest);
    }
    // Strictly ephemeral in-memory partition (no persist: prefix, zero shared cookies/profile).
    const partition = `t3-guest-preview-${++nextPreviewPartition}`;
    const session = Electron.session.fromPartition(partition);
    session.setPermissionCheckHandler(() => false);
    session.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
    session.on("will-download", (event) => event.preventDefault());

    const view = new Electron.WebContentsView({
      webPreferences: {
        ...webPreferences,
        session,
        preload: NodePath.join(__dirname, "t3-guest-preview-preload.cjs"),
      },
    });
    const wc = view.webContents;
    const forbiddenOrigin = boundGuest?.origin;

    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (event, url) => {
      if (!validatePreviewUrl(url, forbiddenOrigin)) {
        event.preventDefault();
      }
    });
    wc.on("will-redirect", (event, url) => {
      if (!validatePreviewUrl(url, forbiddenOrigin)) {
        event.preventDefault();
      }
    });

    const entry: PreviewEntry = {
      tabKey,
      view,
      attachedWindow: undefined,
      pendingPick: undefined,
      state: {
        tabKey,
        url: sanitizePreviewPageUrl(initialUrl),
        title: null,
        loading: true,
        canGoBack: false,
        canGoForward: false,
        error: null,
      },
    };
    entries.set(tabKey, entry);
    entryByWebContentsId.set(wc.id, entry);

    wc.on("did-start-navigation", (_event, url, _isInPlace, isMainFrame) => {
      if (!isMainFrame) return;
      cancelPick(entry);
      const clean = sanitizePreviewPageUrl(url);
      updateEntryState(entry, { ...(clean ? { url: clean } : {}), loading: true, error: null });
    });
    wc.on("did-start-loading", () => {
      updateEntryState(entry, { loading: true });
    });
    wc.on("did-stop-loading", () => {
      updateEntryState(entry, { loading: false });
    });
    wc.on("page-title-updated", (_event, title) => {
      updateEntryState(entry, { title: title.trim().slice(0, 120) || null });
    });
    wc.on("did-fail-load", (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      cancelPick(entry);
      updateEntryState(entry, {
        loading: false,
        error: errorDescription || `Page failed to load (${errorCode})`,
      });
    });
    wc.on("render-process-gone", () => {
      cancelPick(entry);
      updateEntryState(entry, { loading: false, error: "Preview page stopped unexpectedly." });
    });

    return entry;
  }

  function onChildPicked(event: Electron.IpcMainEvent, payload: unknown) {
    const entry = entryByWebContentsId.get(event.sender.id);
    if (!entry || !entry.pendingPick || !payload || typeof payload !== "object") return;
    const { requestId, element } = payload as { requestId?: unknown; element?: unknown };
    if (requestId !== entry.pendingPick.requestId) return;
    const pending = entry.pendingPick;
    entry.pendingPick = undefined;
    const wc = entry.view.webContents;
    const authoritativeUrl = wc.isDestroyed() ? entry.state.url : wc.getURL();
    const authoritativeTitle = wc.isDestroyed() ? entry.state.title : wc.getTitle();
    const sanitized = sanitizePickedElement(
      element,
      authoritativeUrl,
      authoritativeTitle || null,
      () => DateTime.formatIso(DateTime.nowUnsafe()),
    );
    pending.resolve(sanitized);
  }

  function onChildCancelled(event: Electron.IpcMainEvent, payload: unknown) {
    const entry = entryByWebContentsId.get(event.sender.id);
    if (!entry || !entry.pendingPick) return;
    const requestId =
      payload && typeof payload === "object"
        ? (payload as { requestId?: unknown }).requestId
        : undefined;
    if (requestId !== undefined && requestId !== entry.pendingPick.requestId) return;
    const pending = entry.pendingPick;
    entry.pendingPick = undefined;
    pending.resolve(null);
  }

  const handleOpen = async (event: Electron.IpcMainInvokeEvent, raw: unknown) => {
    if (!isAuthorized(event) || !raw || typeof raw !== "object") {
      throw new Error("Unauthorized preview request.");
    }
    const { tabKey, url } = raw as { tabKey?: unknown; url?: unknown };
    if (!isValidTabKey(tabKey)) throw new Error("Invalid preview tab key.");
    const validUrl = validatePreviewUrl(url, boundGuest?.origin);
    if (!validUrl) throw new Error("Only http and https URLs without credentials are allowed.");

    let entry = entries.get(tabKey);
    const created = !entry;
    if (!entry) {
      entry = createEntry(tabKey, validUrl);
      if (activeTabKey === tabKey) syncPlacement();
    }
    if (created || entry.view.webContents.getURL() !== validUrl) {
      cancelPick(entry);
      updateEntryState(entry, {
        url: sanitizePreviewPageUrl(validUrl),
        loading: true,
        error: null,
      });
      void entry.view.webContents.loadURL(validUrl).catch(() => {});
    }
    return entry.state;
  };

  const handleNavigate = async (event: Electron.IpcMainInvokeEvent, raw: unknown) => {
    if (!isAuthorized(event) || !raw || typeof raw !== "object") {
      throw new Error("Unauthorized preview request.");
    }
    const { tabKey, url } = raw as { tabKey?: unknown; url?: unknown };
    if (!isValidTabKey(tabKey)) throw new Error("Invalid preview tab key.");
    const validUrl = validatePreviewUrl(url, boundGuest?.origin);
    if (!validUrl) throw new Error("Only http and https URLs without credentials are allowed.");
    let entry = entries.get(tabKey);
    if (!entry) entry = createEntry(tabKey, validUrl);
    cancelPick(entry);
    updateEntryState(entry, {
      url: sanitizePreviewPageUrl(validUrl),
      loading: true,
      error: null,
    });
    void entry.view.webContents.loadURL(validUrl).catch(() => {});
    return entry.state;
  };

  const handleBounds = async (event: Electron.IpcMainInvokeEvent, raw: unknown) => {
    if (!isAuthorized(event) || !raw || typeof raw !== "object") return;
    const { tabKey, rect } = raw as { tabKey?: unknown; rect?: unknown };
    if (!isValidTabKey(tabKey)) return;
    if (rect === null) {
      if (activeTabKey === tabKey) {
        activeSlotRect = null;
        syncPlacement();
      }
      return;
    }
    if (!isValidRect(rect)) return;
    if (activeTabKey !== tabKey) {
      for (const entry of entries.values()) {
        if (entry.tabKey !== tabKey && entry.pendingPick) cancelPick(entry);
      }
    }
    activeTabKey = tabKey;
    activeSlotRect = rect;
    syncPlacement();
  };

  const handleHistory = async (event: Electron.IpcMainInvokeEvent, raw: unknown) => {
    if (!isAuthorized(event) || !raw || typeof raw !== "object") return;
    const { tabKey, delta } = raw as { tabKey?: unknown; delta?: unknown };
    if (!isValidTabKey(tabKey) || (delta !== -1 && delta !== 1)) return;
    const entry = entries.get(tabKey);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    cancelPick(entry);
    if (delta === -1 && entry.view.webContents.navigationHistory.canGoBack()) {
      entry.view.webContents.navigationHistory.goBack();
    } else if (delta === 1 && entry.view.webContents.navigationHistory.canGoForward()) {
      entry.view.webContents.navigationHistory.goForward();
    }
  };

  const handleReload = async (event: Electron.IpcMainInvokeEvent, raw: unknown) => {
    if (!isAuthorized(event) || !raw || typeof raw !== "object") return;
    const { tabKey, ignoreCache } = raw as { tabKey?: unknown; ignoreCache?: unknown };
    if (!isValidTabKey(tabKey)) return;
    const entry = entries.get(tabKey);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    cancelPick(entry);
    if (ignoreCache === true) entry.view.webContents.reloadIgnoringCache();
    else entry.view.webContents.reload();
  };

  const handleStop = async (event: Electron.IpcMainInvokeEvent, raw: unknown) => {
    if (!isAuthorized(event) || !raw || typeof raw !== "object") return;
    const { tabKey } = raw as { tabKey?: unknown };
    if (!isValidTabKey(tabKey)) return;
    const entry = entries.get(tabKey);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    entry.view.webContents.stop();
  };

  const handleClose = async (event: Electron.IpcMainInvokeEvent, raw: unknown) => {
    if (!isAuthorized(event) || !raw || typeof raw !== "object") return;
    const { tabKey } = raw as { tabKey?: unknown };
    if (!isValidTabKey(tabKey)) return;
    const entry = entries.get(tabKey);
    if (entry) destroyEntry(entry, false);
  };

  const handlePickStart = async (
    event: Electron.IpcMainInvokeEvent,
    raw: unknown,
  ): Promise<T3GuestPickedElement | null> => {
    if (!isAuthorized(event) || !raw || typeof raw !== "object") {
      throw new Error("Unauthorized preview pick request.");
    }
    const { tabKey } = raw as { tabKey?: unknown };
    if (!isValidTabKey(tabKey)) throw new Error("Invalid preview tab key.");
    const entry = entries.get(tabKey);
    if (!entry || entry.view.webContents.isDestroyed() || entry.tabKey !== activeTabKey) {
      return null;
    }
    for (const other of entries.values()) {
      if (other.pendingPick) cancelPick(other);
    }
    const requestId = NodeCrypto.randomUUID();
    return new Promise<T3GuestPickedElement | null>((resolve) => {
      entry.pendingPick = { requestId, resolve };
      entry.view.webContents.focus();
      entry.view.webContents.send(t3PreviewChildStartPick, { requestId });
    });
  };

  const handlePickCancel = async (event: Electron.IpcMainInvokeEvent, raw: unknown) => {
    if (!isAuthorized(event) || !raw || typeof raw !== "object") return;
    const { tabKey } = raw as { tabKey?: unknown };
    if (isValidTabKey(tabKey)) {
      const entry = entries.get(tabKey);
      if (entry) cancelPick(entry);
      return;
    }
    for (const entry of entries.values()) cancelPick(entry);
  };

  const ipc = Electron.ipcMain;
  ipc.handle(t3GuestPreviewOpen, handleOpen);
  ipc.handle(t3GuestPreviewNavigate, handleNavigate);
  ipc.handle(t3GuestPreviewBounds, handleBounds);
  ipc.handle(t3GuestPreviewHistory, handleHistory);
  ipc.handle(t3GuestPreviewReload, handleReload);
  ipc.handle(t3GuestPreviewStop, handleStop);
  ipc.handle(t3GuestPreviewClose, handleClose);
  ipc.handle(t3GuestPreviewPickStart, handlePickStart);
  ipc.handle(t3GuestPreviewPickCancel, handlePickCancel);
  ipc.on(t3PreviewChildPicked, onChildPicked);
  ipc.on(t3PreviewChildCancelled, onChildCancelled);

  function clearAllEntries() {
    for (const entry of entries.values()) {
      destroyEntry(entry, false);
    }
    activeTabKey = undefined;
    activeSlotRect = null;
  }

  return {
    bind(contents: Electron.WebContents, origin: string) {
      clearAllEntries();
      boundGuest = { contents, origin };
    },
    unbind() {
      clearAllEntries();
      boundGuest = undefined;
      hostLayout = undefined;
    },
    syncHostLayout(
      window: Electron.BrowserWindow | undefined,
      guestBounds: Electron.Rectangle | null,
    ) {
      if (!window || window.isDestroyed() || !guestBounds) {
        hostLayout = undefined;
        syncPlacement();
        return;
      }
      hostLayout = { window, guestBounds };
      syncPlacement();
    },
    dispose() {
      disposed = true;
      clearAllEntries();
      boundGuest = undefined;
      hostLayout = undefined;
      ipc.removeHandler(t3GuestPreviewOpen);
      ipc.removeHandler(t3GuestPreviewNavigate);
      ipc.removeHandler(t3GuestPreviewBounds);
      ipc.removeHandler(t3GuestPreviewHistory);
      ipc.removeHandler(t3GuestPreviewReload);
      ipc.removeHandler(t3GuestPreviewStop);
      ipc.removeHandler(t3GuestPreviewClose);
      ipc.removeHandler(t3GuestPreviewPickStart);
      ipc.removeHandler(t3GuestPreviewPickCancel);
      ipc.off(t3PreviewChildPicked, onChildPicked);
      ipc.off(t3PreviewChildCancelled, onChildCancelled);
    },
  };
}
