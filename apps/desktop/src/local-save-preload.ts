import { contextBridge, ipcRenderer } from "electron";
import { installLocalSave } from "./electron/LocalSaveGuest.ts";

if (process.isMainFrame) {
  const finish = contextBridge.executeInMainWorld({ func: installLocalSave, args: [] });
  ipcRenderer.on("local-save-result", (_, url: string, name: string | null) => finish(url, name));
}
