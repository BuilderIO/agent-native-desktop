import { ipcRenderer } from "electron";
import {
  flushAppearance,
  readAppearance,
  saveAppearance,
  t3Appearance,
} from "./electron/T3Appearance.ts";

// Isolated sandbox world. Expose no bridge or Node APIs to the guest.
if (process.isMainFrame && location.protocol === "http:" && location.hostname === "127.0.0.1") {
  const key = "t3code:client-settings:v1";
  const initial: unknown = ipcRenderer.sendSync(readAppearance);
  if (typeof initial === "string" && localStorage.getItem(key) === null) {
    localStorage.setItem(key, initial);
  }
  let last = initial;
  function flush() {
    try {
      const text = localStorage.getItem(key);
      if (!text || text.length > 128 * 1024) return;
      const next = t3Appearance(JSON.parse(text));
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
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", flush);
}
