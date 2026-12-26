import { ipcRenderer } from "electron";
import { CODE_SERVER_EDIT_CHANNEL } from "./ipc/channels.ts";

if (process.isMainFrame) {
  const edited = () => ipcRenderer.send(CODE_SERVER_EDIT_CHANNEL);
  for (const event of ["paste", "cut", "drop"]) window.addEventListener(event, edited, true);
  window.addEventListener(
    "beforeinput",
    (event) => {
      if (
        ["historyUndo", "historyRedo", "insertFromPaste", "insertFromDrop", "deleteByCut"].includes(
          event.inputType,
        )
      )
        edited();
    },
    true,
  );
  // The Mac Edit menu dispatches Undo as a shortcut. Workbench menus can edit Monaco directly.
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.metaKey && event.key.toLowerCase() === "z") edited();
    },
    true,
  );
  window.addEventListener(
    "pointerdown",
    (event) => {
      if ((event.target as Element | null)?.closest?.('[role="menuitem"]')) edited();
    },
    true,
  );
}
