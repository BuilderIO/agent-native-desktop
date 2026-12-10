import {
  DESKTOP_NATIVE_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
} from "@agent-native/shell/appProfile";
import type { OffRecordAction, OffRecordNotice } from "@agent-native/native/meeting-surfaces";

export function isMeetingRecordingAppUrl(address: string): boolean {
  const entry = resolveWorkspaceApps(
    DESKTOP_NATIVE_WORKSPACES,
    DESKTOP_ORIGIN_ALLOWLIST,
  ).entries.find((candidate) => candidate.appId === "meeting-notes");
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
  command:
    | "start"
    | "start-calendar"
    | "replace"
    | "stop"
    | "status"
    | "inactivity-dismiss"
    | "inactivity-resume"
    | "off-record-request"
    | "off-record-respond";
  noteId: string;
  expectedClientRecordingId?: string;
  outcomeId?: string;
  offRecordAction?: OffRecordAction;
};

type InactivityOutcome = { id: string; minutes: number };
export type MeetingPageRecordingSnapshot = {
  state: string;
  active: boolean;
  clientRecordingId?: string;
  inactivity?: InactivityOutcome;
  offRecord?: OffRecordNotice;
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
  captureSnapshot(noteId: string): Promise<{ clientRecordingId: string | undefined } | undefined>;
  snapshot(): { state: string; noteId: string | undefined };
  inactivityOutcome?(noteId: string): Promise<InactivityOutcome | undefined>;
  actOnInactivityOutcome?(
    action: "dismiss" | "resume",
    noteId: string,
    outcomeId: string,
    current: () => boolean,
  ): Promise<void>;
  requestOffRecord?(
    noteId: string,
    expectedClientRecordingId: string,
    current: () => boolean,
  ): Promise<void>;
  offRecordNotice?(noteId: string): Promise<OffRecordNotice | undefined>;
  actOnOffRecord?(
    action: OffRecordAction,
    noteId: string,
    id: string,
    current: () => boolean,
  ): Promise<void>;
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
    const snapshot = async (): Promise<MeetingPageRecordingSnapshot> => {
      const [inactivity, offRecord] = await Promise.all([
        options.inactivityOutcome?.(request.noteId),
        options.offRecordNotice?.(request.noteId),
      ]);
      const capture = await options.captureSnapshot(request.noteId);
      check();
      const value = options.snapshot();
      const state =
        capture && value.noteId === request.noteId
          ? value.state
          : offRecord?.kind === "paused"
            ? "paused"
            : "ready";
      const active = state === "recording" || state === "stopping";
      return {
        state,
        active,
        ...(active && capture?.clientRecordingId
          ? { clientRecordingId: capture.clientRecordingId }
          : {}),
        ...(inactivity ? { inactivity: { id: inactivity.id, minutes: inactivity.minutes } } : {}),
        ...(offRecord ? { offRecord } : {}),
      };
    };
    if (request.command === "status") return snapshot();
    if (request.command === "off-record-request") {
      const { expectedClientRecordingId } = request;
      if (!expectedClientRecordingId) throw new Error("Missing off-record recording ID");
      await options.requestOffRecord?.(request.noteId, expectedClientRecordingId, current);
      return snapshot();
    }
    if (request.command === "off-record-respond") {
      if (!request.outcomeId || !request.offRecordAction)
        throw new Error("Invalid off-record response");
      await options.actOnOffRecord?.(
        request.offRecordAction,
        request.noteId,
        request.outcomeId,
        current,
      );
      return snapshot();
    }
    if (request.command === "inactivity-dismiss" || request.command === "inactivity-resume") {
      const outcome = await options.inactivityOutcome?.(request.noteId);
      check();
      if (outcome && outcome.id === request.outcomeId) {
        await options.actOnInactivityOutcome?.(
          request.command === "inactivity-dismiss" ? "dismiss" : "resume",
          request.noteId,
          outcome.id,
          current,
        );
      }
      return snapshot();
    }
    if (pending) {
      if (
        request.command !== "replace" ||
        pending.command !== "replace" ||
        request.noteId !== pending.noteId
      )
        throw new Error("Meeting capture is busy");
      await pending.work;
      return snapshot();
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
      return await snapshot();
    } finally {
      pending = undefined;
    }
  };
}
