import { INLINE_APP_HEIGHT_MESSAGE } from "@t3tools/shared/inlineApp";
import { ipcRenderer } from "electron";

// A <webview> page is its own parent window, so the height it posts never reaches the host by itself.
window.addEventListener("message", (event) => {
  if (event.source === window && event.data?.type === INLINE_APP_HEIGHT_MESSAGE) {
    ipcRenderer.sendToHost(INLINE_APP_HEIGHT_MESSAGE, event.data);
  }
});
