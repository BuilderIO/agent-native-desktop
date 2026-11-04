import { expect, it, vi } from "vite-plus/test";
import {
  createMeetingCaptureAccess,
  prepareCaptureWith,
  type MeetingCaptureAccessDependencies,
  type MeetingCapturePermissionStatus,
} from "./MeetingCaptureAccess.ts";

type Statuses = {
  microphone: MeetingCapturePermissionStatus;
  "system-audio": MeetingCapturePermissionStatus;
  accessibility: MeetingCapturePermissionStatus;
};

function fixture(initial: Partial<Statuses> = {}) {
  let statuses: Statuses = {
    microphone: "granted",
    "system-audio": "granted",
    accessibility: "granted",
    ...initial,
  };
  const calls: string[] = [];
  const askMicrophone = vi.fn(async () => {
    calls.push("askMicrophone");
    return true;
  });
  const requestScreen = vi.fn(async () => {
    calls.push("requestScreen");
  });
  const requestAccessibility = vi.fn(() => {
    calls.push("requestAccessibility");
  });
  const showGuide = vi.fn(async () => {
    calls.push("showGuide");
  });
  const changed = vi.fn(() => {
    calls.push("changed");
  });
  const dependencies: MeetingCaptureAccessDependencies = {
    statuses: () => ({ ...statuses }),
    askMicrophone,
    requestScreen,
    requestAccessibility,
    showGuide,
    changed,
  };
  return {
    access: createMeetingCaptureAccess(dependencies),
    calls,
    askMicrophone,
    requestScreen,
    requestAccessibility,
    showGuide,
    changed,
    set: (next: Partial<Statuses>) => {
      statuses = { ...statuses, ...next };
    },
  };
}

it("does nothing until a capture request actually needs preparation", () => {
  const f = fixture();
  expect(f.calls).toEqual([]);
  expect(f.showGuide).not.toHaveBeenCalled();
  expect(f.changed).not.toHaveBeenCalled();
});

it("prepares already-granted audio capture without any prompt or guide", async () => {
  const f = fixture();
  await f.access.prepare(() => true);
  expect(f.calls).toEqual([]);
});

it("shows the guide and rejects without prompting when the microphone is denied", async () => {
  const f = fixture({ microphone: "denied" });
  await expect(f.access.prepare(() => true)).rejects.toThrow("Meeting capture permission required");
  expect(f.calls).toEqual(["showGuide"]);
  expect(f.askMicrophone).not.toHaveBeenCalled();
  expect(f.changed).not.toHaveBeenCalled();
});

it("asks for the microphone exactly once on unknown, re-reads the status, then continues", async () => {
  const f = fixture({ microphone: "unknown" });
  f.askMicrophone.mockImplementation(async () => {
    f.calls.push("askMicrophone");
    f.set({ microphone: "granted" });
    return true;
  });
  await f.access.prepare(() => true);
  expect(f.askMicrophone).toHaveBeenCalledTimes(1);
  expect(f.calls).toEqual(["askMicrophone"]);
});

it("shows the guide and rejects when the microphone stays ungranted after being asked", async () => {
  const f = fixture({ microphone: "unknown" });
  f.askMicrophone.mockImplementation(async () => {
    f.calls.push("askMicrophone");
    f.set({ microphone: "denied" });
    return false;
  });
  await expect(f.access.prepare(() => true)).rejects.toThrow();
  expect(f.calls).toEqual(["askMicrophone", "showGuide"]);
});

it("requests screen capture on unknown and re-reads the status", async () => {
  const f = fixture({ "system-audio": "unknown" });
  f.requestScreen.mockImplementation(async () => {
    f.calls.push("requestScreen");
    f.set({ "system-audio": "granted" });
  });
  await f.access.prepare(() => true);
  expect(f.calls).toEqual(["requestScreen"]);
  expect(f.askMicrophone).not.toHaveBeenCalled();
});

it("shows the guide and rejects without requesting screen capture when it is denied", async () => {
  const f = fixture({ "system-audio": "denied" });
  await expect(f.access.prepare(() => true)).rejects.toThrow();
  expect(f.calls).toEqual(["showGuide"]);
  expect(f.requestScreen).not.toHaveBeenCalled();
});

it("never touches accessibility while preparing audio capture", async () => {
  const f = fixture({ accessibility: "denied" });
  await f.access.prepare(() => true);
  expect(f.calls).toEqual([]);
  expect(f.requestAccessibility).not.toHaveBeenCalled();
});

it("abandons a request whose validity ends mid-await without showing the guide", async () => {
  const f = fixture({ microphone: "unknown" });
  let current = true;
  f.askMicrophone.mockImplementation(async () => {
    f.calls.push("askMicrophone");
    current = false;
    f.set({ microphone: "denied" });
    return false;
  });
  await f.access.prepare(() => current);
  expect(f.calls).toEqual(["askMicrophone"]);
  expect(f.showGuide).not.toHaveBeenCalled();
  expect(f.changed).not.toHaveBeenCalled();
});

it("keeps two concurrent requests independent so a stale request cannot adopt a fresh one", async () => {
  const f = fixture({ microphone: "unknown" });
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.askMicrophone.mockImplementation(async () => {
    f.calls.push("askMicrophone");
    await gate;
    f.set({ microphone: "granted" });
    return true;
  });
  let first = true;
  const stale = f.access.prepare(() => first);
  first = false;
  const fresh = f.access.prepare(() => true);
  release!();
  await Promise.all([stale, fresh]);
  expect(f.askMicrophone).toHaveBeenCalledTimes(2);
  expect(f.calls.filter((call) => call === "askMicrophone")).toHaveLength(2);
  expect(f.showGuide).not.toHaveBeenCalled();
});

it("prompts only the missing permissions during a user-chosen fix and refreshes the menu", async () => {
  const f = fixture({ microphone: "unknown", "system-audio": "unknown", accessibility: "denied" });
  f.askMicrophone.mockImplementation(async () => {
    f.calls.push("askMicrophone");
    f.set({ microphone: "granted" });
    return true;
  });
  f.requestScreen.mockImplementation(async () => {
    f.calls.push("requestScreen");
    f.set({ "system-audio": "granted" });
  });
  f.requestAccessibility.mockImplementation(() => {
    f.calls.push("requestAccessibility");
    f.set({ accessibility: "granted" });
  });
  await f.access.fix(() => true);
  expect(f.calls).toEqual(["askMicrophone", "requestScreen", "requestAccessibility", "changed"]);
  expect(f.showGuide).not.toHaveBeenCalled();
});

it("shows the guide and still refreshes the menu when permissions remain missing after a fix", async () => {
  const f = fixture({ microphone: "denied", "system-audio": "denied", accessibility: "denied" });
  await f.access.fix(() => true);
  expect(f.calls).toEqual(["requestAccessibility", "showGuide", "changed"]);
  expect(f.askMicrophone).not.toHaveBeenCalled();
  expect(f.requestScreen).not.toHaveBeenCalled();
});

it("refreshes the menu when a fix finds permissions already granted", async () => {
  const f = fixture();
  await f.access.fix(() => true);
  expect(f.calls).toEqual(["changed"]);
});

it("does not refresh the menu when a fix request is no longer valid", async () => {
  const f = fixture({ microphone: "unknown" });
  let current = true;
  f.askMicrophone.mockImplementation(async () => {
    f.calls.push("askMicrophone");
    current = false;
    return true;
  });
  await f.access.fix(() => current);
  expect(f.changed).not.toHaveBeenCalled();
  expect(f.showGuide).not.toHaveBeenCalled();
});

it("microphone-only capture and repair never request or require system audio", async () => {
  const f = fixture({ "system-audio": "denied" });
  await f.access.prepare(() => true, { systemAudio: false });
  expect(f.calls).toEqual([]);
  await f.access.fix(() => true, { systemAudio: false });
  expect(f.calls).toEqual(["changed"]);
});

it("prepareCaptureWith resolves the preference at demand time and honors a microphone-only change", async () => {
  const f = fixture({ "system-audio": "denied" });
  let systemAudio = true;
  const prepare = () =>
    prepareCaptureWith(
      f.access,
      () => ({ systemAudio }),
      () => true,
    );
  // Screen recording denied while system audio is still required: the guide shows and it throws.
  await expect(prepare()).rejects.toThrow("Meeting capture permission required");
  expect(f.requestScreen).not.toHaveBeenCalled();
  f.calls.length = 0;
  // The user switched to microphone-only: the same bound helper no longer requires system audio.
  systemAudio = false;
  await prepare();
  expect(f.calls).toEqual([]);
  expect(f.requestScreen).not.toHaveBeenCalled();
});
