import { describe, expect, it, vi } from "vite-plus/test";
import { createMeetingPageRecording, isMeetingRecordingAppUrl } from "./MeetingPageRecording.ts";

describe("note-page native recording", () => {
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
      ownsCapture: async (id) => captureOwned && noteId === id,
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
