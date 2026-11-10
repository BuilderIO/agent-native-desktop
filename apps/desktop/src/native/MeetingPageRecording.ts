import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
} from "@agent-native/shell/appProfile";

export function isMeetingRecordingAppUrl(address: string): boolean {
  const entry = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (candidate) => candidate.appId === "meeting-notes",
  );
  if (!entry) return false;
  try {
    const url = new URL(address);
    const base = new URL(entry.url);
    const prefix = base.pathname.replace(/\/$/, "");
    return (
      url.origin === base.origin &&
      !url.username &&
      !url.password &&
      (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))
    );
  } catch {
    return false;
  }
}

export type MeetingPageRecordingRequest = {
  command: "start" | "stop" | "status";
  noteId: string;
};

export function createMeetingPageRecording<Sender>(options: {
  /** Where an audio-path failure is written; the trace line names the command that threw. */
  recordAudioFailure?(command: "start" | "stop", error: unknown): void;
  authorize(sender: Sender, noteId: string): () => boolean;
  start(noteId: string, isCurrent: () => boolean): Promise<void>;
  finish(): Promise<void>;
  snapshot(): { state: string; noteId: string | undefined };
}) {
  let pending = false;
  return async (request: MeetingPageRecordingRequest, sender: Sender) => {
    const current = options.authorize(sender, request.noteId);
    const check = () => {
      if (!current()) throw new Error("Meeting session changed");
    };
    check();
    const snapshot = () => {
      const value = options.snapshot();
      return {
        state: value.noteId === request.noteId ? value.state : "ready",
        active:
          value.noteId === request.noteId &&
          (value.state === "recording" || value.state === "stopping"),
      };
    };
    if (request.command === "status") return snapshot();
    if (pending) throw new Error("Meeting capture is busy");
    if (request.command === "stop" && options.snapshot().noteId !== request.noteId)
      throw new Error("This note is not recording");
    pending = true;
    try {
      check();
      try {
        if (request.command === "start") await options.start(request.noteId, current);
        else await options.finish();
      } catch (error) {
        options.recordAudioFailure?.(request.command, error);
        throw error;
      }
      check();
      return snapshot();
    } finally {
      pending = false;
    }
  };
}
