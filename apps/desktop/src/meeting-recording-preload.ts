import { contextBridge, ipcRenderer } from "electron";

const request = (command: "start" | "stop" | "status", noteId: string) =>
  ipcRenderer.invoke("desktop:meeting-page-recording", { command, noteId });

contextBridge.exposeInMainWorld("agentNativeMeetingRecording", {
  start: (noteId: string) => request("start", noteId),
  stop: (noteId: string) => request("stop", noteId),
  status: (noteId: string) => request("status", noteId),
});
