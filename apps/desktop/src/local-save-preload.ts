import { contextBridge, ipcRenderer } from "electron";
import { installLocalSave } from "./electron/LocalSaveGuest.ts";

if (process.isMainFrame) {
  const prefix = "--local-save-extension=";
  const extension = process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
  const finish = contextBridge.executeInMainWorld({
    func: installLocalSave,
    args: [extension ?? ""],
  });
  ipcRenderer.on("local-save-result", (_, url: string, name: string | null) => finish(url, name));
}
