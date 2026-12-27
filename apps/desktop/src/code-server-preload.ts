import { ipcRenderer } from "electron";
import { CODE_SERVER_EDIT_CHANNEL } from "./ipc/channels.ts";

if (process.isMainFrame) {
  const edited = () => ipcRenderer.send(CODE_SERVER_EDIT_CHANNEL);
  for (const event of [
    "beforeinput",
    "input",
    "keydown",
    "pointerdown",
    "paste",
    "cut",
    "drop",
    "compositionend",
  ])
    window.addEventListener(event, edited, true);

  // Monaco can receive inserted text only on Chromium's EditContext, outside the DOM event path.
  window.addEventListener(
    "focusin",
    (event) => {
      const target = event.target as (EventTarget & { editContext?: EventTarget | null }) | null;
      target?.editContext?.addEventListener("textupdate", edited, true);
    },
    true,
  );
}
