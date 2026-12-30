import {
  readBanners,
  bannerState,
  openBanners,
  refreshBannersOnFocus,
} from "./electron/T3BannerChannels.ts";
import { installGuestLinks } from "./electron/T3GuestLinks.ts";
import { contextBridge, ipcRenderer } from "electron";
import {
  flushAppearance,
  hostAppearance,
  guestThemeKey,
  createGuestTheme,
  readAppearance,
  saveAppearance,
  t3Appearance,
} from "./electron/T3Appearance.ts";
import { composerKey, draftLimit, readDrafts, saveDrafts, t3Drafts } from "./electron/T3Drafts.ts";
import {
  T3_GUEST_PREVIEW_CAPABILITY,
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
  type T3GuestPreviewBridge,
  type T3GuestPreviewEvent,
} from "./electron/T3GuestPreviewContract.ts";

// Isolated sandbox world. Expose only the narrow opt-in guest preview/picker bridge on the local guest main frame.
if (process.isMainFrame && location.protocol === "http:" && location.hostname === "127.0.0.1") {
  contextBridge.executeInMainWorld({ func: installGuestLinks, args: [] });
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Only macOS hosts expose the app notification pane.
  if (process.platform === "darwin") {
    let off = false;
    contextBridge.exposeInMainWorld("t3MacBanners", {
      off: () => off,
      open: () => {
        if (off && navigator.userActivation.isActive) ipcRenderer.send(openBanners);
      },
    });
    ipcRenderer.on(bannerState, (_event, disabled: unknown) => {
      if (off === (disabled === true)) return;
      off = disabled === true;
      window.dispatchEvent(new Event("t3-banner-settings"));
    });
    refreshBannersOnFocus(window, () => ipcRenderer.send(readBanners));
    ipcRenderer.send(readBanners);
  }
  const previewBridge: T3GuestPreviewBridge = {
    version: 1,
    capability: T3_GUEST_PREVIEW_CAPABILITY,
    open: (input) => ipcRenderer.invoke(t3GuestPreviewOpen, input),
    navigate: (input) => ipcRenderer.invoke(t3GuestPreviewNavigate, input),
    bounds: (input) => ipcRenderer.invoke(t3GuestPreviewBounds, input),
    history: (input) => ipcRenderer.invoke(t3GuestPreviewHistory, input),
    reload: (input) => ipcRenderer.invoke(t3GuestPreviewReload, input),
    stop: (input) => ipcRenderer.invoke(t3GuestPreviewStop, input),
    close: (input) => ipcRenderer.invoke(t3GuestPreviewClose, input),
    pickStart: (input) => ipcRenderer.invoke(t3GuestPreviewPickStart, input),
    pickCancel: (input) => ipcRenderer.invoke(t3GuestPreviewPickCancel, input),
    subscribe: (listener) => {
      const handler = (_event: unknown, payload: unknown) => {
        if (payload && typeof payload === "object") listener(payload as T3GuestPreviewEvent);
      };
      ipcRenderer.on(t3GuestPreviewEventChannel, handler);
      return () => ipcRenderer.off(t3GuestPreviewEventChannel, handler);
    },
  };
  contextBridge.exposeInMainWorld("t3GuestPreview", previewBridge);
  const key = "t3code:client-settings:v1";
  // Restore before T3 reads its router and composer stores. A reload in the
  // current session may already have more recent edits than the recovery copy.
  const saved: unknown = ipcRenderer.sendSync(readDrafts);
  try {
    if (typeof saved === "string" && localStorage.getItem(composerKey) === null) {
      const recovered = JSON.parse(saved);
      localStorage.setItem(composerKey, JSON.stringify(recovered.store));
      if (recovered.path && location.pathname === "/" && !location.search && !location.hash)
        history.replaceState(history.state, "", recovered.path);
    }
  } catch {
    // An unavailable storage area must not block opening the guest.
  }
  const initial: unknown = ipcRenderer.sendSync(readAppearance);
  if (typeof initial === "string") {
    const { guestMode, ...settings } = JSON.parse(initial);
    if (guestMode && localStorage.getItem(guestThemeKey) === null)
      localStorage.setItem(guestThemeKey, guestMode);
    if (Object.keys(settings).length && localStorage.getItem(key) === null)
      localStorage.setItem(key, JSON.stringify(settings));
  }
  const theme = createGuestTheme(localStorage, (key) =>
    window.dispatchEvent(
      new StorageEvent("storage", {
        key,
        storageArea: localStorage,
        newValue: localStorage.getItem(key),
      }),
    ),
  );
  ipcRenderer.on(hostAppearance, (_event, mode: unknown) => {
    if (mode === "light" || mode === "dark" || mode === null) theme.match(mode);
  });
  let last = initial;
  let lastDraft = localStorage.getItem(composerKey);
  let lastPath = location.pathname;
  function flushDrafts() {
    try {
      const text = localStorage.getItem(composerKey);
      const path = location.pathname;
      if (text === lastDraft && path === lastPath) return;
      lastDraft = text;
      lastPath = path;
      if (text && text.length > draftLimit) return;
      const empty = { version: 9, state: { draftsByThreadKey: {} } };
      const next = t3Drafts({ path, store: text === null ? empty : JSON.parse(text) });
      if (next !== undefined)
        ipcRenderer.send(saveDrafts, next ?? JSON.stringify({ path: null, store: empty }));
    } catch {
      // Ignore incomplete browser writes rather than clearing a recoverable draft.
    }
  }
  function flush() {
    flushDrafts();
    try {
      const text = localStorage.getItem(key) ?? "{}";
      if (!text || text.length > 128 * 1024) return;
      const next = t3Appearance({ ...JSON.parse(text), guestMode: theme.choice() });
      if (!next || next === last) return;
      last = next;
      ipcRenderer.send(saveAppearance, next);
    } catch {
      // Ignore invalid or unavailable browser settings. Leave the last good copy alone.
    }
  }
  let pending: number | undefined;
  function afterInput() {
    window.clearTimeout(pending);
    // T3 commits its own localStorage state after a 300 ms debounce.
    pending = window.setTimeout(flush, 500);
  }
  ipcRenderer.on(flushAppearance, flush);
  window.addEventListener("click", afterInput, true);
  window.addEventListener("change", afterInput, true);
  window.addEventListener("input", afterInput, true);
  window.addEventListener("keyup", afterInput, true);
  window.addEventListener("pagehide", () => {
    flush();
    theme.match(null);
  });
  document.addEventListener("visibilitychange", flush);
}
