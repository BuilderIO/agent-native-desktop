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

export type MeetingNewNoteBlocked = {
  title: string;
  description: string;
};

export type MeetingPageRecordingRequest = {
  command: "start" | "start-calendar" | "replace" | "stop" | "status";
  noteId: string;
};

export function createMeetingPageRecording<Sender>(options: {
  authorize(
    sender: Sender,
    noteId: string,
    command: MeetingPageRecordingRequest["command"],
  ): (() => boolean) | Promise<() => boolean>;
  startCalendar(noteId: string, isCurrent: () => boolean, sender: Sender): Promise<void>;
  start(noteId: string, isCurrent: () => boolean): Promise<void>;
  replace(noteId: string, isCurrent: () => boolean): Promise<void>;
  finish(noteId: string, isCurrent: () => boolean): Promise<void>;
  ownsCapture(noteId: string): Promise<boolean>;
  snapshot(): { state: string; noteId: string | undefined };
}) {
  let pending:
    | { command: MeetingPageRecordingRequest["command"]; noteId: string; work: Promise<void> }
    | undefined;
  return async (request: MeetingPageRecordingRequest, sender: Sender) => {
    const authorization = options.authorize(sender, request.noteId, request.command);
    const current = typeof authorization === "function" ? authorization : await authorization;
    const check = () => {
      if (!current()) throw new Error("Meeting session changed");
    };
    check();
    const snapshot = (owned = true) => {
      const value = options.snapshot();
      const state = owned && value.noteId === request.noteId ? value.state : "ready";
      return { state, active: state === "recording" || state === "stopping" };
    };
    const ownedSnapshot = async () => {
      const owned = await options.ownsCapture(request.noteId);
      check();
      return snapshot(owned);
    };
    if (request.command === "status") return ownedSnapshot();
    if (pending) {
      if (
        request.command !== "replace" ||
        pending.command !== "replace" ||
        request.noteId !== pending.noteId
      )
        throw new Error("Meeting capture is busy");
      await pending.work;
      return ownedSnapshot();
    }
    const work =
      request.command === "start"
        ? options.start(request.noteId, current)
        : request.command === "start-calendar"
          ? options.startCalendar(request.noteId, current, sender)
          : request.command === "replace"
            ? options.replace(request.noteId, current)
            : options.finish(request.noteId, current);
    pending = { command: request.command, noteId: request.noteId, work };
    try {
      await work;
      check();
      return snapshot();
    } finally {
      pending = undefined;
    }
  };
}
