import {
  INLINE_APP_HEIGHT_MESSAGE,
  INLINE_APP_THEME_MESSAGE,
  isInlineAppThemeUpdate,
} from "@t3tools/shared/inlineApp";
import { ipcRenderer } from "electron";

// A <webview> page is its own parent window, so the height it posts never reaches the host by itself.
window.addEventListener("message", (event) => {
  if (event.source === window && event.data?.type === INLINE_APP_HEIGHT_MESSAGE) {
    ipcRenderer.sendToHost(INLINE_APP_HEIGHT_MESSAGE, event.data);
  }
});

ipcRenderer.on(INLINE_APP_THEME_MESSAGE, (_event, data) => {
  if (!isInlineAppThemeUpdate(data)) return;
  const targetOrigin =
    window.location.origin && window.location.origin !== "null" ? window.location.origin : "*";
  window.postMessage(data, targetOrigin);
});
