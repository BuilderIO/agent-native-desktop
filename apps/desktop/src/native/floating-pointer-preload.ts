import { contextBridge, ipcRenderer } from "electron";

import {
  FLOATING_POINTER_HOVER_CHANNEL,
  FLOATING_SURFACE_DRAG_CHANNEL,
  type FloatingSurfaceDragPayload,
} from "./FloatingPointerBridge.ts";

/**
 * The floating meeting surfaces (dock, notice) are sandboxed renderers with no preload of their
 * own, so they had no way to say "the pointer is on the card" and the host had to poll the OS
 * cursor. Minimal bridge keeps every other bridge out of a window that is click-through most of its life.
 */
contextBridge.exposeInMainWorld("desktopBridge", {
  native: {
    reportFloatingHover: (inside: boolean) =>
      ipcRenderer.send(FLOATING_POINTER_HOVER_CHANNEL, inside),
    reportFloatingDrag: (payload: FloatingSurfaceDragPayload) =>
      ipcRenderer.send(FLOATING_SURFACE_DRAG_CHANNEL, payload),
  },
});
