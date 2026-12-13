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

// Isolated sandbox world. Expose no bridge or Node APIs to the guest.
if (process.isMainFrame && location.protocol === "http:" && location.hostname === "127.0.0.1") {
  const key = "t3code:client-settings:v1";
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
  function flush() {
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
    pending = window.setTimeout(flush, 300);
  }
  ipcRenderer.on(flushAppearance, flush);
  window.addEventListener("click", afterInput, true);
  window.addEventListener("change", afterInput, true);
  window.addEventListener("keyup", afterInput, true);
  window.addEventListener("pagehide", () => {
    flush();
    theme.match(null);
  });
  document.addEventListener("visibilitychange", flush);
}
