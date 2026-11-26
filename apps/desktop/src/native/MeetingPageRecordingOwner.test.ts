import { describe, expect, it, vi } from "vite-plus/test";
import { createMeetingPageRecording } from "./MeetingPageRecording.ts";
import { createMeetingPageRecordingOwner } from "./MeetingPageRecordingOwner.ts";

const meetingOrigin = "https://labs.agent-native.com";

function fixture() {
  const rawSession = {};
  const selectedSession = {};
  const otherSession = {};
  const hostWebContents = {};
  const frame = {
    url: `${meetingOrigin}/meeting-notes-2/meeting/qa-note`,
    destroyed: false,
    isDestroyed() {
      return this.destroyed;
    },
  };
  const subframe = {
    url: `${meetingOrigin}/meeting-notes-2/meeting/qa-note`,
    destroyed: false,
    isDestroyed() {
      return this.destroyed;
    },
  };
  const contents = {
    destroyed: false,
    type: "webview",
    hostWebContents,
    mainFrame: frame,
    session: rawSession,
    isDestroyed() {
      return this.destroyed;
    },
    getType() {
      return this.type;
    },
  };
  const main = {
    destroyed: false,
    webContents: hostWebContents,
    isDestroyed() {
      return this.destroyed;
    },
  };
  let epoch = 1;
  let selected = selectedSession;
  let live = true;
  let root = main;
  let note = "qa-note";
  let windowVisible = true;
  const isVisibleGuest = vi.fn(async () => true);
  const sessionFor = vi.fn((session: object) =>
    session === rawSession ? selectedSession : otherSession,
  );
  const selectedNote = vi.fn(() => note);
  const ownsGuest = vi.fn((url: string, origin: string, session: object) => {
    try {
      const parsed = new URL(url);
      return (
        session === rawSession &&
        origin === meetingOrigin &&
        parsed.origin === meetingOrigin &&
        (parsed.pathname === "/meeting-notes-2" || parsed.pathname.startsWith("/meeting-notes-2/"))
      );
    } catch {
      return false;
    }
  });
  const owner = createMeetingPageRecordingOwner({
    meetingOrigin,
    mainWindow: () => root,
    fromId: (id) => (id === 11 ? contents : undefined),
    bindingEpoch: () => epoch,
    isLive: () => live,
    ownsGuest,
    sessionFor,
    selectSession: () => selected,
    selectedNote,
    noteForUrl: (url) => new URL(url).pathname.split("/").at(-1),
    isWindowVisible: () => windowVisible,
    isVisibleGuest,
  });
  const sender = { sender: { id: 11 }, senderFrame: frame };
  return {
    owner,
    sender,
    main,
    contents,
    frame,
    subframe,
    rawSession,
    selectedSession,
    otherSession,
    ownsGuest,
    sessionFor,
    selectedNote,
    isVisibleGuest,
    hideWindow() {
      windowVisible = false;
    },
    selectOtherSession() {
      selected = otherSession;
    },
    setEpoch(value: number) {
      epoch = value;
    },
    dispose() {
      live = false;
    },
    replaceRoot() {
      root = {
        destroyed: false,
        webContents: {},
        isDestroyed() {
          return this.destroyed;
        },
      };
    },
    setNote(value: string) {
      note = value;
    },
  };
}

describe("meeting page recording owner", () => {
  it("binds the current main-frame guest to the cached adapter for its raw session", () => {
    const f = fixture();
    const isCurrent = f.owner.authorize(f.sender, "qa-note");
    expect(isCurrent()).toBe(true);
    expect(f.sessionFor).toHaveBeenCalledWith(f.rawSession, meetingOrigin);
    expect(f.ownsGuest).toHaveBeenCalledWith(f.frame.url, meetingOrigin, f.rawSession);
    expect(() => f.owner.authorize(f.sender, "another-note")).toThrow(
      "Untrusted meeting recording sender",
    );
  });

  it("does not accept caller-provided session data as the session owner", () => {
    const f = fixture();
    const eventWithSpoofedSession = Object.assign({}, f.sender, {
      session: f.otherSession,
    });
    expect(f.owner.authorize(eventWithSpoofedSession, "qa-note")()).toBe(true);
    expect(f.sessionFor.mock.calls.length).toBeGreaterThan(0);
    expect(f.sessionFor.mock.calls.every(([session]) => session === f.rawSession)).toBe(true);
  });

  it("rejects a stale shortcut guest even when its meeting URL and host window still match", () => {
    const f = fixture();
    const current = f.owner.bindGuest(f.contents);
    expect(current()).toBe(true);
    f.selectOtherSession();
    expect(current()).toBe(false);
    expect(f.owner.bindGuest(f.contents)()).toBe(false);
  });

  it("rejects a root window sender and a same-webContents subframe", () => {
    const root = fixture();
    root.contents.type = "window";
    expect(() => root.owner.authorize(root.sender, "qa-note")).toThrow(
      "Untrusted meeting recording sender",
    );

    const child = fixture();
    expect(() =>
      child.owner.authorize({ ...child.sender, senderFrame: child.subframe }, "qa-note"),
    ).toThrow("Untrusted meeting recording sender");
  });

  it("rejects foreign app paths and a different Electron session", () => {
    const foreignPath = fixture();
    foreignPath.frame.url = `${meetingOrigin}/clips`;
    expect(() => foreignPath.owner.authorize(foreignPath.sender, "qa-note")).toThrow();

    const foreignOrigin = fixture();
    foreignOrigin.frame.url = "https://foreign.invalid/meeting-notes-2/meeting/qa-note";
    expect(() => foreignOrigin.owner.authorize(foreignOrigin.sender, "qa-note")).toThrow();

    const otherPartition = fixture();
    otherPartition.contents.session = otherPartition.otherSession;
    otherPartition.ownsGuest.mockReturnValue(true);
    expect(() => otherPartition.owner.authorize(otherPartition.sender, "qa-note")).toThrow(
      "Untrusted meeting recording sender",
    );
    expect(
      otherPartition.sessionFor.mock.calls.some(
        ([session]) => session === otherPartition.otherSession,
      ),
    ).toBe(true);
  });

  it("rejects an ambiguous selected-note result", () => {
    const f = fixture();
    f.selectedNote.mockImplementation(() => {
      throw new Error("Open one meeting note before recording");
    });
    expect(() => f.owner.authorize(f.sender, "qa-note")).toThrow(
      "Open one meeting note before recording",
    );
  });

  it("rejects off-record responses from a non-note guest even when the requested note is open", async () => {
    const f = fixture();
    const actOnOffRecord = vi.fn();
    const recording = createMeetingPageRecording<typeof f.sender>({
      authorize: f.owner.authorize,
      start: vi.fn(),
      startCalendar: vi.fn(),
      replace: vi.fn(),
      finish: vi.fn(),
      captureSnapshot: async () => undefined,
      snapshot: () => ({ state: "ready", noteId: undefined }),
      actOnOffRecord,
    });
    const request = {
      command: "off-record-respond",
      noteId: "qa-note",
      outcomeId: "current",
      offRecordAction: "resume",
    } as const;
    const noteUrl = f.frame.url;
    f.frame.url = `${meetingOrigin}/meeting-notes-2`;
    await expect(recording(request, f.sender)).rejects.toThrow(
      "Untrusted meeting recording sender",
    );
    expect(actOnOffRecord).not.toHaveBeenCalled();
    f.frame.url = noteUrl;
    const current = f.owner.authorize(f.sender, "qa-note");
    f.frame.url = noteUrl.replace("qa-note", "another-note");
    expect(current()).toBe(false);
  });

  it("invalidates authorization when disposed or when the owned root is replaced", () => {
    const disposed = fixture();
    const afterDispose = disposed.owner.authorize(disposed.sender, "qa-note");
    disposed.dispose();
    expect(afterDispose()).toBe(false);

    const replaced = fixture();
    const afterReplace = replaced.owner.authorize(replaced.sender, "qa-note");
    replaced.replaceRoot();
    expect(afterReplace()).toBe(false);
  });

  it("invalidates an in-flight request when its note frame is destroyed", async () => {
    const f = fixture();
    let release!: () => void;
    let entered!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const start = vi.fn(async (_id: string, isCurrent: () => boolean) => {
      entered();
      await pending;
      if (!isCurrent()) throw new Error("Meeting session changed");
    });
    const recording = createMeetingPageRecording<typeof f.sender>({
      authorize: (sender, noteId) => f.owner.authorize(sender, noteId),
      start,
      startCalendar: vi.fn(),
      replace: vi.fn(),
      finish: async () => {},
      captureSnapshot: async () => undefined,
      snapshot: () => ({ state: "ready", noteId: undefined }),
    });
    const request = recording({ command: "start", noteId: "qa-note" }, f.sender);
    await started;
    f.frame.destroyed = true;
    release();
    await expect(request).rejects.toThrow("Meeting session changed");
    expect(start).toHaveBeenCalledOnce();
  });

  it("authorizes calendar starts only for the visible owned note and revalidates its frame", async () => {
    const f = fixture();
    const startCalendar = vi.fn(async (_id: string, _current: () => boolean) => {});
    const recording = createMeetingPageRecording<typeof f.sender>({
      authorize: (sender, id, command) =>
        command === "start-calendar"
          ? f.owner.authorizeCalendar(sender, id)
          : f.owner.authorize(sender, id),
      start: vi.fn(),
      startCalendar,
      replace: vi.fn(),
      finish: vi.fn(),
      captureSnapshot: async () => undefined,
      snapshot: () => ({ state: "ready", noteId: undefined }),
    });
    const request = () => recording({ command: "start-calendar", noteId: "qa-note" }, f.sender);
    f.isVisibleGuest.mockResolvedValueOnce(false);
    await expect(request()).rejects.toThrow("Meeting note is not visible");
    expect(startCalendar).not.toHaveBeenCalled();

    const visibility = Promise.withResolvers<boolean>();
    f.isVisibleGuest.mockReturnValueOnce(visibility.promise);
    const pending = request();
    const url = f.frame.url;
    f.frame.url = url.replace("qa-note", "other-note");
    visibility.resolve(true);
    await expect(pending).rejects.toThrow("Meeting note is not visible");
    expect(startCalendar).not.toHaveBeenCalled();

    f.frame.url = url;
    await request();
    expect(startCalendar).toHaveBeenCalledExactlyOnceWith(
      "qa-note",
      expect.any(Function),
      f.sender,
    );
    f.hideWindow();
    const current = startCalendar.mock.lastCall?.[1];
    expect(current?.()).toBe(false);
  });
});
