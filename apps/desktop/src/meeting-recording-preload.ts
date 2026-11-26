import { contextBridge, ipcRenderer } from "electron";
import {
  MEETING_NEW_NOTE_BLOCKED_CHANNEL,
  MEETING_PAGE_RECORDING_CHANNEL,
  MEETING_SYSTEM_RESUME_CHANNEL,
} from "./ipc/channels.ts";
import type {
  MeetingNewNoteBlocked,
  MeetingPageRecordingRequest,
} from "./native/MeetingPageRecording.ts";

const request = (
  command: MeetingPageRecordingRequest["command"],
  noteId: string,
  outcomeId?: string,
  offRecordAction?: MeetingPageRecordingRequest["offRecordAction"],
) =>
  ipcRenderer.invoke(MEETING_PAGE_RECORDING_CHANNEL, {
    command,
    noteId,
    ...(outcomeId === undefined ? {} : { outcomeId }),
    ...(offRecordAction === undefined ? {} : { offRecordAction }),
  });

contextBridge.exposeInMainWorld("agentNativeMeetingRecording", {
  start: (noteId: string, options?: { replace?: boolean }) =>
    request(options?.replace === true ? "replace" : "start", noteId),
  startCalendar: (noteId: string) => request("start-calendar", noteId),
  onSystemResume(listener: () => void) {
    const receive = () => listener();
    ipcRenderer.on(MEETING_SYSTEM_RESUME_CHANNEL, receive);
    return () => ipcRenderer.removeListener(MEETING_SYSTEM_RESUME_CHANNEL, receive);
  },
  stop: (noteId: string) => request("stop", noteId),
  status: (noteId: string) => request("status", noteId),
  requestOffRecord: (noteId: string) => request("off-record-request", noteId),
  respondOffRecord: (
    noteId: string,
    id: string,
    action: NonNullable<MeetingPageRecordingRequest["offRecordAction"]>,
  ) => request("off-record-respond", noteId, id, action),
  dismissInactivity: (noteId: string, outcomeId: string) =>
    request("inactivity-dismiss", noteId, outcomeId),
  resumeInactivity: (noteId: string, outcomeId: string) =>
    request("inactivity-resume", noteId, outcomeId),
  onNewNoteBlocked(listener: (message: MeetingNewNoteBlocked) => void) {
    const receive = (_event: Electron.IpcRendererEvent, message: MeetingNewNoteBlocked) =>
      listener(message);
    ipcRenderer.on(MEETING_NEW_NOTE_BLOCKED_CHANNEL, receive);
    return () => ipcRenderer.removeListener(MEETING_NEW_NOTE_BLOCKED_CHANNEL, receive);
  },
});
