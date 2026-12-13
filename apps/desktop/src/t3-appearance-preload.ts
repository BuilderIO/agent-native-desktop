import { ipcRenderer } from "electron";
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

// Isolated sandbox world. Expose no bridge or Node APIs to the guest.
if (process.isMainFrame && location.protocol === "http:" && location.hostname === "127.0.0.1") {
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
