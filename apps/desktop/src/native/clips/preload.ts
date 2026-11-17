import { contextBridge, ipcRenderer } from "electron";

import * as IpcChannels from "../../ipc/channels.ts";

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
  // Source lib/updater.ts: the Clips app owned its updater and app.tsx:5342 renders
  // <UpdateBanner /> in the recorder home. The desktop shell runs that engine in the main
  // process and broadcasts its state to every window, so the recorder window reuses the same
  // channels instead of growing a second updater.
  updates: {
    getState: () => ipcRenderer.invoke(IpcChannels.UPDATE_GET_STATE_CHANNEL),
    check: () => ipcRenderer.invoke(IpcChannels.UPDATE_CHECK_CHANNEL),
    download: () => ipcRenderer.invoke(IpcChannels.UPDATE_DOWNLOAD_CHANNEL),
    install: (version?: string) => ipcRenderer.invoke(IpcChannels.UPDATE_INSTALL_CHANNEL, version),
    onState(listener: (state: unknown) => void) {
      const receive = (_event: unknown, state: unknown) => {
        if (typeof state === "object" && state !== null) listener(state);
      };
      ipcRenderer.on(IpcChannels.UPDATE_STATE_CHANNEL, receive);
      return () => ipcRenderer.removeListener(IpcChannels.UPDATE_STATE_CHANNEL, receive);
    },
  },
});
