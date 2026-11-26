import { describe, expect, it, vi } from "vite-plus/test";
import * as Channels from "../ipc/channels.ts";
import { createMeetingPageRecording, isMeetingRecordingAppUrl } from "./MeetingPageRecording.ts";

describe("note-page native recording", () => {
  it("exposes recording commands and an independent New Note blocked subscription", async () => {
    const exposeInMainWorld = vi.fn();
    const invoke = vi.fn();
    const on = vi.fn();
    const removeListener = vi.fn();
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
    }));
    try {
      await import("../meeting-recording-preload.ts");
      expect(exposeInMainWorld).toHaveBeenCalledExactlyOnceWith(
        "agentNativeMeetingRecording",
        expect.any(Object),
      );
      const bridge = exposeInMainWorld.mock.calls[0]![1];
      const listener = vi.fn();
      const unsubscribe = bridge.onNewNoteBlocked(listener);
      const receive = on.mock.calls[0]![1];
      expect(on).toHaveBeenCalledExactlyOnceWith(
        Channels.MEETING_NEW_NOTE_BLOCKED_CHANNEL,
        receive,
      );
      const message = { title: "Already transcribing", description: "Finish the current meeting." };
      receive({}, message);
      expect(listener).toHaveBeenCalledExactlyOnceWith(message);
      unsubscribe();
      expect(removeListener).toHaveBeenCalledExactlyOnceWith(
        Channels.MEETING_NEW_NOTE_BLOCKED_CHANNEL,
        receive,
      );

      bridge.start("qa-note", { replace: true });
      bridge.startCalendar("qa-note");
      bridge.resumeInactivity("qa-note", "latest");
      bridge.dismissInactivity("qa-note", "latest");
      bridge.requestOffRecord("qa-note", "recording-1");
      bridge.respondOffRecord("qa-note", "prompt", "pause");
      bridge.respondOffRecord("qa-note", "prompt", "resume");
      expect(invoke.mock.calls).toEqual([
        [Channels.MEETING_PAGE_RECORDING_CHANNEL, { command: "replace", noteId: "qa-note" }],
        [Channels.MEETING_PAGE_RECORDING_CHANNEL, { command: "start-calendar", noteId: "qa-note" }],
        [
          Channels.MEETING_PAGE_RECORDING_CHANNEL,
          { command: "inactivity-resume", noteId: "qa-note", outcomeId: "latest" },
        ],
        [
          Channels.MEETING_PAGE_RECORDING_CHANNEL,
          { command: "inactivity-dismiss", noteId: "qa-note", outcomeId: "latest" },
        ],
        [
          Channels.MEETING_PAGE_RECORDING_CHANNEL,
          {
            command: "off-record-request",
            noteId: "qa-note",
            expectedClientRecordingId: "recording-1",
          },
        ],
        [
          Channels.MEETING_PAGE_RECORDING_CHANNEL,
          {
            command: "off-record-respond",
            noteId: "qa-note",
            outcomeId: "prompt",
            offRecordAction: "pause",
          },
        ],
        [
          Channels.MEETING_PAGE_RECORDING_CHANNEL,
          {
            command: "off-record-respond",
            noteId: "qa-note",
            outcomeId: "prompt",
            offRecordAction: "resume",
          },
        ],
      ]);

      const resumed = vi.fn();
      const removeResumeListener = bridge.onSystemResume(resumed);
      const receiveResume = on.mock.calls[1]![1];
      expect(on).toHaveBeenLastCalledWith(Channels.MEETING_SYSTEM_RESUME_CHANNEL, receiveResume);
      receiveResume({});
      expect(resumed).toHaveBeenCalledExactlyOnceWith();
      removeResumeListener();
      expect(removeListener).toHaveBeenLastCalledWith(
        Channels.MEETING_SYSTEM_RESUME_CHANNEL,
        receiveResume,
      );
    } finally {
      vi.doUnmock("electron");
    }
  });

  it("exposes the page bridge only beneath the catalog's meeting app path", () => {
    expect(isMeetingRecordingAppUrl("https://labs.agent-native.com/meeting-notes-2")).toBe(true);
    expect(
      isMeetingRecordingAppUrl("https://labs.agent-native.com/meeting-notes-2/meeting/qa"),
    ).toBe(true);
    for (const url of [
      "https://labs.agent-native.com/clips",
      "https://labs.agent-native.com/meeting-notes-2-other",
      "https://foreign.invalid/meeting-notes-2",
      "https://user@labs.agent-native.com/meeting-notes-2",
      "invalid",
    ])
      expect(isMeetingRecordingAppUrl(url)).toBe(false);
  });
  const fixture = () => {
    let state = "ready";
    let noteId: string | undefined;
    let current = true;
    let captureOwned = true;
    const start = vi.fn(async (id: string, _isCurrent: () => boolean) => {
      noteId = id;
      state = "recording";
    });
    const replace = vi.fn(async (id: string, _isCurrent: () => boolean) => {
      noteId = id;
      state = "recording";
    });
    const finish = vi.fn(async (id: string, isCurrent: () => boolean) => {
      if (!captureOwned || id !== noteId || !isCurrent())
        throw new Error("This note is not recording");
      state = "ready";
      noteId = undefined;
    });
    const authorize = vi.fn(
      (sender: string, id: string) => () =>
        current && sender === "owned-main-frame" && (id === "qa-note" || id === "new-note"),
    );
    const request = createMeetingPageRecording({
      authorize,
      start,
      startCalendar: vi.fn(),
      replace,
      finish,
      captureSnapshot: async (id) =>
        captureOwned && noteId === id ? { clientRecordingId: undefined } : undefined,
      snapshot: () => ({ state, noteId }),
    });
    return {
      request,
      start,
      replace,
      finish,
      switchAccount: () => {
        captureOwned = false;
      },
      revoke: () => {
        current = false;
      },
    };
  };
  it("starts and finishes the existing native controller for the open note", async () => {
    const f = fixture();
    await expect(
      f.request({ command: "start", noteId: "qa-note" }, "owned-main-frame"),
    ).resolves.toEqual({ state: "recording", active: true });
    expect(f.start).toHaveBeenCalledWith("qa-note", expect.any(Function));
    await expect(
      f.request({ command: "stop", noteId: "qa-note" }, "owned-main-frame"),
    ).resolves.toEqual({ state: "ready", active: false });
    expect(f.finish).toHaveBeenCalledExactlyOnceWith("qa-note", expect.any(Function));
  });
  it("dispatches replacement only for explicit owned-note requests", async () => {
    const f = fixture();
    await f.request({ command: "start", noteId: "qa-note" }, "owned-main-frame");
    expect(f.replace).not.toHaveBeenCalled();
    await expect(f.request({ command: "replace", noteId: "new-note" }, "foreign")).rejects.toThrow(
      "session changed",
    );
    expect(f.replace).not.toHaveBeenCalled();
    const request = { command: "replace", noteId: "new-note" } as const;
    const first = f.request(request, "owned-main-frame");
    const duplicate = f.request(request, "owned-main-frame");
    await expect(first).resolves.toEqual({ state: "recording", active: true });
    await expect(duplicate).resolves.toEqual({ state: "recording", active: true });
    expect(f.replace).toHaveBeenCalledExactlyOnceWith("new-note", expect.any(Function));
    expect(f.start).toHaveBeenCalledTimes(1);
  });
  it("denies a foreign frame, another note and revoked ownership before native work", async () => {
    const f = fixture();
    for (const [sender, noteId] of [
      ["foreign", "qa-note"],
      ["owned-main-frame", "other-note"],
    ])
      await expect(f.request({ command: "start", noteId: noteId! }, sender!)).rejects.toThrow();
    f.revoke();
    await expect(
      f.request({ command: "start", noteId: "qa-note" }, "owned-main-frame"),
    ).rejects.toThrow();
    expect(f.start).not.toHaveBeenCalled();
  });
  it("reports inactive status and refuses a same-ID stop under another account", async () => {
    const f = fixture();
    await f.request({ command: "start", noteId: "qa-note" }, "owned-main-frame");
    f.switchAccount();
    await expect(
      f.request({ command: "status", noteId: "qa-note" }, "owned-main-frame"),
    ).resolves.toEqual({ state: "ready", active: false });
    await expect(
      f.request({ command: "stop", noteId: "qa-note" }, "owned-main-frame"),
    ).rejects.toThrow("This note is not recording");
  });

  it("exposes inactivity and accepts only the current outcome of the authorized note", async () => {
    let outcome: { id: string; minutes: number } | undefined = { id: "latest", minutes: 15 };
    const act = vi.fn(async () => {
      outcome = undefined;
    });
    const request = createMeetingPageRecording({
      authorize: (sender: string, noteId) => () => sender === "owner" && noteId === "qa-note",
      start: vi.fn(),
      startCalendar: vi.fn(),
      replace: vi.fn(),
      captureSnapshot: async () => undefined,
      finish: vi.fn(),
      snapshot: () => ({ state: "ready", noteId: undefined }),
      inactivityOutcome: async () => outcome,
      actOnInactivityOutcome: act,
    });
    const noteId = "qa-note";
    await expect(request({ command: "status", noteId }, "owner")).resolves.toEqual({
      state: "ready",
      active: false,
      inactivity: outcome,
    });
    await expect(
      request({ command: "inactivity-resume", noteId, outcomeId: "latest" }, "foreign"),
    ).rejects.toThrow("session changed");
    await request({ command: "inactivity-dismiss", noteId, outcomeId: "older" }, "owner");
    expect(act).not.toHaveBeenCalled();
    const resume = { command: "inactivity-resume", noteId, outcomeId: "latest" } as const;
    await request(resume, "owner");
    await request(resume, "owner");
    expect(act).toHaveBeenCalledExactlyOnceWith("resume", noteId, "latest", expect.any(Function));
  });
  it("projects the off-record prompt and pause only to the authorized note page", async () => {
    const noteId = "qa-note";
    let clientRecordingId = "recording-1";
    const prompt = { kind: "prompt", id: "current", keepsAt: 30_000 } as const;
    const paused = { kind: "paused", id: "current" } as const;
    let notice: typeof prompt | typeof paused | undefined;
    let active = true;
    let captureOwned = true;
    const requestOffRecord = vi.fn(async () => {
      notice = prompt;
    });
    const actOnOffRecord = vi.fn(async (action: string, id: string, promptId: string) => {
      if (id !== noteId || promptId !== notice?.id) return;
      active = action === "resume";
      if (active) clientRecordingId = "recording-2";
      notice = active ? undefined : paused;
    });
    const request = createMeetingPageRecording({
      authorize: (sender: string) => () => sender === "owner",
      start: vi.fn(),
      startCalendar: vi.fn(),
      replace: vi.fn(),
      finish: vi.fn(),
      captureSnapshot: async (id) =>
        active && captureOwned && id === noteId ? { clientRecordingId } : undefined,
      snapshot: () => ({ state: active ? "recording" : "ready", noteId }),
      requestOffRecord,
      offRecordNotice: async (id) => (id === noteId ? notice : undefined),
      actOnOffRecord,
    });
    const status = { command: "status", noteId } as const;
    await expect(request(status, "owner")).resolves.toEqual({
      state: "recording",
      active: true,
      clientRecordingId,
    });
    captureOwned = false;
    await expect(request(status, "owner")).resolves.toEqual({ state: "ready", active: false });
    captureOwned = true;
    const pauseRequest = { command: "off-record-request", noteId } as const;
    for (const invalid of [
      pauseRequest,
      { ...pauseRequest, expectedClientRecordingId: "" },
      { ...pauseRequest, outcomeId: clientRecordingId },
    ]) {
      await expect(request(invalid, "owner")).rejects.toThrow("Missing off-record recording ID");
    }
    const valid = { ...pauseRequest, expectedClientRecordingId: clientRecordingId };
    await expect(request(valid, "foreign")).rejects.toThrow("session changed");
    expect(requestOffRecord).not.toHaveBeenCalled();
    await expect(request(valid, "owner")).resolves.toEqual({
      state: "recording",
      active: true,
      clientRecordingId,
      offRecord: prompt,
    });
    expect(requestOffRecord).toHaveBeenCalledExactlyOnceWith(
      noteId,
      clientRecordingId,
      expect.any(Function),
    );
    const response = { command: "off-record-respond", noteId, outcomeId: "current" } as const;
    await expect(request({ ...response, offRecordAction: "pause" }, "foreign")).rejects.toThrow(
      "session changed",
    );
    expect(actOnOffRecord).not.toHaveBeenCalled();
    await expect(request({ ...response, offRecordAction: "pause" }, "owner")).resolves.toEqual({
      state: "paused",
      active: false,
      offRecord: paused,
    });
    await expect(request({ command: "status", noteId: "other-note" }, "owner")).resolves.toEqual({
      state: "ready",
      active: false,
    });
    await expect(request({ ...response, offRecordAction: "resume" }, "owner")).resolves.toEqual({
      state: "recording",
      active: true,
      clientRecordingId: "recording-2",
    });
  });
  it("rejects inactivity status if the note page changes during identity validation", async () => {
    let current = true;
    const entered = Promise.withResolvers<void>();
    const lookup = Promise.withResolvers<{ id: string; minutes: number }>();
    const request = createMeetingPageRecording({
      authorize: () => () => current,
      start: vi.fn(),
      startCalendar: vi.fn(),
      replace: vi.fn(),
      finish: vi.fn(),
      captureSnapshot: async () => undefined,
      snapshot: () => ({ state: "ready", noteId: undefined }),
      inactivityOutcome: () => {
        entered.resolve();
        return lookup.promise;
      },
    });
    const status = request({ command: "status", noteId: "qa-note" }, "owner");
    await entered.promise;
    current = false;
    lookup.resolve({ id: "latest", minutes: 15 });
    await expect(status).rejects.toThrow("session changed");
  });
  it("retains native finish failure for an explicit retry", async () => {
    const f = fixture();
    await f.request({ command: "start", noteId: "qa-note" }, "owned-main-frame");
    f.finish.mockRejectedValueOnce(new Error("Upload unavailable"));
    await expect(
      f.request({ command: "stop", noteId: "qa-note" }, "owned-main-frame"),
    ).rejects.toThrow("Upload unavailable");
    await expect(
      f.request({ command: "status", noteId: "qa-note" }, "owned-main-frame"),
    ).resolves.toEqual({ state: "recording", active: true });
    await f.request({ command: "stop", noteId: "qa-note" }, "owned-main-frame");
    expect(f.finish).toHaveBeenCalledTimes(2);
  });
  it("serializes start requests and refuses stale results", async () => {
    const f = fixture();
    let release!: () => void;
    f.start.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const first = f.request({ command: "start", noteId: "qa-note" }, "owned-main-frame");
    await expect(
      f.request({ command: "start", noteId: "qa-note" }, "owned-main-frame"),
    ).rejects.toThrow("busy");
    f.revoke();
    release();
    await expect(first).rejects.toThrow("session changed");
  });
  it("carries live page ownership through delayed permission acquisition", async () => {
    const f = fixture();
    let grant!: () => void;
    const permission = new Promise<void>((resolve) => {
      grant = resolve;
    });
    const beginHelper = vi.fn();
    const checks: boolean[] = [];
    f.start.mockImplementationOnce(async (_id, isCurrent) => {
      checks.push(isCurrent());
      await permission;
      checks.push(isCurrent());
      if (!isCurrent()) throw new Error("Meeting session changed");
      beginHelper();
    });
    const start = f.request({ command: "start", noteId: "qa-note" }, "owned-main-frame");
    f.revoke();
    grant();
    await expect(start).rejects.toThrow("session changed");
    expect(checks).toEqual([true, false]);
    expect(beginHelper).not.toHaveBeenCalled();
  });
});
