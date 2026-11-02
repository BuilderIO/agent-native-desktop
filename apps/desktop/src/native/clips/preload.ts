import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("recorder", {
  request: (command: string, payload?: unknown) =>
    ipcRenderer.invoke("desktop:clips-recorder", command, payload),
  onCommand(callback: (command: string) => void) {
    const receive = (_event: unknown, command: unknown) => {
      if (typeof command === "string") callback(command);
    };
    ipcRenderer.on("desktop:clips-command", receive);
    return () => ipcRenderer.removeListener("desktop:clips-command", receive);
  },
});
