import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("agentNativeDisplayCapture", {
  prepare: (surface: "monitor" | "window") =>
    ipcRenderer.invoke("desktop:prepare-display-capture", surface),
});
