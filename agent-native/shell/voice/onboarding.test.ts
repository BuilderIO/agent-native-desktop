import { describe, expect, it, vi } from "vite-plus/test";
import {
  VoiceOnboardingController,
  type VoiceSetupHost,
  type VoiceSetupEvent,
  type VoiceSetupPermissions,
} from "./onboarding";

type SavedProgress = {
  version: 1;
  step: "welcome" | "microphone" | "accessibility" | "shortcut" | "practice" | "complete";
  shortcut: "fn" | "control+space" | "option+space";
};
function fixture(now?: () => number, progress?: SavedProgress) {
  let emit: (event: VoiceSetupEvent) => void = () => {};
  const permissions = {
    microphone: "granted",
    accessibility: "granted",
    inputMonitoring: "granted",
  } as const;
  const host: VoiceSetupHost = {
    checkPermissions: vi.fn(async () => permissions),
    requestPermission: vi.fn(async () => {}),
    registerShortcut: vi.fn(async () => {}),
    preparePractice: vi.fn(async () => {}),
    beginPractice: vi.fn(async () => {}),
    endPractice: vi.fn(async () => {}),
    cancelPractice: vi.fn(async () => {}),
    saveCompletion: vi.fn(async () => {}),
    saveProgress: vi.fn(async () => {}),
    subscribe: (listener) => {
      emit = listener;
      return () => {
        emit = () => {};
      };
    },
  };
  const controller = new VoiceOnboardingController(host, now, progress);
  controller.connect();
  return { host, controller, emit: (event: VoiceSetupEvent) => emit(event) };
}
async function shortcutReady(f: ReturnType<typeof fixture>, advance = true) {
  await f.controller.next();
  await f.controller.next();
  await f.controller.next();
  await f.controller.chooseShortcut("fn");
  f.emit({ type: "key", shortcut: "fn", phase: "down" });
  f.emit({ type: "key", shortcut: "fn", phase: "up" });
  if (advance) await f.controller.next();
}
describe("voice first run", () => {
  it("cannot advance on a settings-open acknowledgement", async () => {
    const f = fixture();
    f.host.checkPermissions = vi.fn(async () => ({
      microphone: "denied",
      accessibility: "unknown",
      inputMonitoring: "unknown",
    }));
    await f.controller.next();
    await f.controller.requestPermission("microphone");
    await f.controller.next();
    expect(f.controller.getSnapshot().step).toBe("microphone");
  });
  it("requires the registered native key down AND up, ignores wrong keys", async () => {
    const f = fixture();
    await f.controller.next();
    await f.controller.next();
    await f.controller.next();
    await f.controller.chooseShortcut("fn");
    f.emit({ type: "key", shortcut: "control+space", phase: "down" });
    f.emit({ type: "key", shortcut: "fn", phase: "up" });
    expect(f.controller.getSnapshot().shortcutTested).toBe(false);
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    expect(f.controller.getSnapshot().shortcutTested).toBe(false);
    f.emit({ type: "key", shortcut: "fn", phase: "up" });
    expect(f.controller.getSnapshot().shortcutTested).toBe(true);
  });
  it("changing shortcut clears previous proof and registration failures permit retry", async () => {
    const f = fixture();
    await shortcutReady(f);
    await f.controller.back();
    vi.mocked(f.host.registerShortcut).mockRejectedValueOnce(new Error("Shortcut is in use"));
    await f.controller.chooseShortcut("control+space");
    expect(f.controller.getSnapshot()).toMatchObject({
      shortcutTested: false,
      registered: false,
      error: "Shortcut is in use",
      busy: false,
    });
    await f.controller.chooseShortcut("control+space");
    expect(f.controller.getSnapshot().registered).toBe(true);
  });
  it("uses the real practice service and only finishes after a matching transcript", async () => {
    const f = fixture();
    await shortcutReady(f);
    f.emit({ type: "transcript", attempt: "foreign", text: "Not ours" });
    await f.controller.finish();
    expect(f.host.saveCompletion).not.toHaveBeenCalled();
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    await vi.waitFor(() => expect(f.host.beginPractice).toHaveBeenCalledOnce());
    const attempt = vi.mocked(f.host.beginPractice).mock.calls[0]![0];
    await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("recording"));
    f.emit({ type: "key", shortcut: "fn", phase: "up" });
    await vi.waitFor(() =>
      expect(f.host.endPractice).toHaveBeenCalledWith(attempt, expect.any(AbortSignal)),
    );
    f.emit({ type: "transcript", attempt, text: "Hello from dictation." });
    await f.controller.finish();
    expect(f.host.saveCompletion).toHaveBeenCalledWith(
      { version: 1, shortcut: "fn" },
      expect.any(AbortSignal),
    );
    expect(f.controller.getSnapshot().step).toBe("complete");
  });
  it("measures only the accepted recording duration, excluding transcription latency", async () => {
    let clock = 1000;
    const f = fixture(() => clock);
    await shortcutReady(f);
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("recording"));
    const attempt = vi.mocked(f.host.beginPractice).mock.calls[0]![0];
    clock = 5000;
    f.emit({ type: "key", shortcut: "fn", phase: "up" });
    await vi.waitFor(() => expect(f.host.endPractice).toHaveBeenCalledOnce());
    clock = 30000;
    f.emit({ type: "transcript", attempt: "foreign", text: "Ignore this" });
    expect(f.controller.getSnapshot().speakingWordsPerMinute).toBeNull();
    f.emit({
      type: "transcript",
      attempt,
      text: "Here are ten words spoken in just four short seconds",
    });
    expect(f.controller.getSnapshot().speakingWordsPerMinute).toBe(150);
    clock = 40000;
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("recording"));
    const secondAttempt = vi.mocked(f.host.beginPractice).mock.calls[1]![0];
    clock = 40500;
    f.emit({ type: "key", shortcut: "fn", phase: "up" });
    await vi.waitFor(() => expect(f.host.endPractice).toHaveBeenCalledTimes(2));
    f.emit({ type: "transcript", attempt: secondAttempt, text: "Brief sample" });
    expect(f.controller.getSnapshot().speakingWordsPerMinute).toBeNull();
    f.controller.disconnect();
  });
  it("failed completion stays retryable without losing dictated text", async () => {
    const f = fixture();
    await shortcutReady(f);
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    await vi.waitFor(() => expect(f.host.beginPractice).toHaveBeenCalledOnce());
    const attempt = vi.mocked(f.host.beginPractice).mock.calls[0]![0];
    f.emit({ type: "key", shortcut: "fn", phase: "up" });
    await vi.waitFor(() => expect(f.host.endPractice).toHaveBeenCalledOnce());
    f.emit({ type: "transcript", attempt, text: "A real result" });
    vi.mocked(f.host.saveCompletion).mockRejectedValueOnce(new Error("Save unavailable"));
    await f.controller.finish();
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "practice",
      transcript: "A real result",
      error: "Save unavailable",
      busy: false,
    });
    await f.controller.finish();
    expect(f.controller.getSnapshot().step).toBe("complete");
  });
  it("a failed or empty retry keeps the earlier transcript and can still finish", async () => {
    const f = fixture();
    await shortcutReady(f);
    const attemptOnce = async (nth: number) => {
      f.emit({ type: "key", shortcut: "fn", phase: "down" });
      await vi.waitFor(() => expect(f.host.beginPractice).toHaveBeenCalledTimes(nth));
      const attempt = vi.mocked(f.host.beginPractice).mock.calls[nth - 1]![0];
      f.emit({ type: "key", shortcut: "fn", phase: "up" });
      await vi.waitFor(() => expect(f.host.endPractice).toHaveBeenCalledTimes(nth));
      return attempt;
    };
    f.emit({ type: "transcript", attempt: await attemptOnce(1), text: "A real result" });
    f.emit({ type: "transcript", attempt: await attemptOnce(2), text: "" });
    expect(f.controller.getSnapshot()).toMatchObject({
      phase: "error",
      transcript: "A real result",
    });
    f.emit({ type: "error", attempt: await attemptOnce(3), message: "No speech detected" });
    expect(f.controller.getSnapshot()).toMatchObject({
      phase: "error",
      transcript: "A real result",
    });
    await f.controller.finish();
    expect(f.controller.getSnapshot().step).toBe("complete");
  });
  it("allows cold activation to finish after the ordinary command timeout", async () => {
    const f = fixture();
    await shortcutReady(f);
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    await vi.waitFor(() => expect(f.host.beginPractice).toHaveBeenCalledOnce());
    const attempt = vi.mocked(f.host.beginPractice).mock.calls[0]![0];
    f.emit({ type: "key", shortcut: "fn", phase: "up" });
    await vi.waitFor(() => expect(f.host.endPractice).toHaveBeenCalledOnce());
    f.emit({ type: "transcript", attempt, text: "A real result" });
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("Timed out")), ms);
      return controller.signal;
    });
    try {
      let complete!: () => void;
      vi.mocked(f.host.saveCompletion).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
      );
      const finish = f.controller.finish();
      await vi.advanceTimersByTimeAsync(20000);
      expect(f.controller.getSnapshot().busy).toBe(true);
      complete();
      await finish;
      expect(f.controller.getSnapshot().step).toBe("complete");
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
      f.controller.disconnect();
    }
  });
  it("permission revocation invalidates shortcut and practice proof", async () => {
    const f = fixture();
    await shortcutReady(f);
    f.host.checkPermissions = vi.fn(async () => ({
      microphone: "denied",
      accessibility: "granted",
      inputMonitoring: "granted",
    }));
    await f.controller.refreshPermissions();
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "microphone",
      shortcutTested: false,
      transcript: "",
    });
  });
  it("disconnect cancels the owned attempt and ignores late results", async () => {
    const f = fixture();
    await shortcutReady(f);
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    await vi.waitFor(() => expect(f.host.beginPractice).toHaveBeenCalledOnce());
    const attempt = vi.mocked(f.host.beginPractice).mock.calls[0]![0];
    f.controller.disconnect();
    f.emit({ type: "transcript", attempt, text: "Late result" });
    expect(f.host.cancelPractice).toHaveBeenCalledWith(attempt);
    expect(f.controller.getSnapshot().transcript).toBe("");
  });
  it("rapid release waits for capture startup before stopping", async () => {
    const f = fixture();
    await shortcutReady(f);
    let ready = () => {};
    f.host.beginPractice = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          ready = resolve;
        }),
    );
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    f.emit({ type: "key", shortcut: "fn", phase: "up" });
    expect(f.host.endPractice).not.toHaveBeenCalled();
    ready();
    await vi.waitFor(() => expect(f.host.endPractice).toHaveBeenCalledOnce());
    f.controller.disconnect();
  });
  it("a missing transcript expires into a visible retry state", async () => {
    const f = fixture();
    await shortcutReady(f);
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("recording"));
    vi.useFakeTimers();
    try {
      f.emit({ type: "key", shortcut: "fn", phase: "up" });
      await vi.advanceTimersByTimeAsync(12001);
      expect(f.controller.getSnapshot()).toMatchObject({
        phase: "error",
        keyHeld: false,
        transcript: "",
        error: "No transcript arrived. Hold the shortcut to try again.",
      });
      expect(f.host.cancelPractice).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      f.controller.disconnect();
    }
  });
  it("does not disable the first screen while the automatic permission read is in flight", async () => {
    const f = fixture();
    let resolveCheck!: (value: VoiceSetupPermissions) => void;
    f.host.checkPermissions = vi.fn(
      () =>
        new Promise<VoiceSetupPermissions>((resolve) => {
          resolveCheck = resolve;
        }),
    );
    const pending = f.controller.refreshPermissions();
    expect(f.controller.getSnapshot().busy).toBe(false);
    resolveCheck({ microphone: "granted", accessibility: "granted", inputMonitoring: "granted" });
    await pending;
    expect(f.controller.getSnapshot().permissions.microphone).toBe("granted");
  });
  it("background permission refresh does not erase a registration error", async () => {
    const f = fixture();
    await shortcutReady(f);
    await f.controller.back();
    vi.mocked(f.host.registerShortcut).mockRejectedValueOnce(new Error("Shortcut unavailable"));
    await f.controller.chooseShortcut("fn");
    await f.controller.refreshPermissions();
    expect(f.controller.getSnapshot().error).toBe("Shortcut unavailable");
  });
  it("first-use model preparation must succeed before practice can start", async () => {
    const f = fixture();
    await shortcutReady(f, false);
    vi.mocked(f.host.preparePractice).mockRejectedValueOnce(
      new Error("Model download unavailable"),
    );
    await f.controller.next();
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "shortcut",
      preparing: false,
      busy: false,
      error: "Model download unavailable",
    });
    expect(f.host.beginPractice).not.toHaveBeenCalled();
    await f.controller.next();
    expect(f.controller.getSnapshot().step).toBe("practice");
  });
  it("shows preparation progress only during the current preparation", async () => {
    const f = fixture();
    await shortcutReady(f, false);
    let finish = () => {};
    f.host.preparePractice = vi.fn(
      async () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const pending = f.controller.next();
    await vi.waitFor(() => expect(f.controller.getSnapshot().preparing).toBe(true));
    const progress = {
      type: "modelProgress",
      modelId: "cohere",
      state: "downloading",
      downloadedBytes: 500,
      totalBytes: 1000,
    } as const;
    f.emit(progress);
    expect(f.controller.getSnapshot()).toMatchObject({ modelProgress: progress });
    finish();
    await pending;
    expect(f.controller.getSnapshot()).toMatchObject({ step: "practice", modelProgress: null });
    f.emit(progress);
    expect(f.controller.getSnapshot()).toMatchObject({ modelProgress: null });
    f.controller.disconnect();
  });
  it("closing during model preparation aborts the download and ignores completion", async () => {
    const f = fixture();
    await shortcutReady(f, false);
    let signal: AbortSignal | undefined;
    let finish = () => {};
    f.host.preparePractice = vi.fn(async (_shortcut, input) => {
      signal = input;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    const pending = f.controller.next();
    await vi.waitFor(() => expect(f.controller.getSnapshot().preparing).toBe(true));
    f.controller.disconnect();
    finish();
    await pending;
    expect(signal?.aborted).toBe(true);
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "shortcut",
      busy: false,
      preparing: false,
    });
    expect(f.host.beginPractice).not.toHaveBeenCalled();
  });
  it("restores saved partial progress and shortcut into a fresh controller", () => {
    const f = fixture(undefined, {
      version: 1,
      step: "accessibility",
      shortcut: "control+space",
    });
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "accessibility",
      shortcut: "control+space",
      registered: false,
      shortcutTested: false,
      transcript: "",
      permissions: {
        microphone: "unknown",
        accessibility: "unknown",
        inputMonitoring: "unknown",
      },
    });
  });
  it("restores a completed setup without resetting to welcome", () => {
    const f = fixture(undefined, { version: 1, step: "complete", shortcut: "option+space" });
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "complete",
      shortcut: "option+space",
    });
  });
  it("resumes a saved practice step at the shortcut so the real key is proven again", () => {
    const f = fixture(undefined, { version: 1, step: "practice", shortcut: "fn" });
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "shortcut",
      shortcut: "fn",
      registered: false,
      shortcutTested: false,
    });
  });
  it("persists each navigation boundary and shortcut selection before claiming it", async () => {
    const f = fixture();
    await f.controller.next();
    expect(f.host.saveProgress).toHaveBeenLastCalledWith(
      { version: 1, step: "microphone", shortcut: "fn" },
      expect.any(AbortSignal),
    );
    expect(f.controller.getSnapshot().step).toBe("microphone");
    await f.controller.next();
    expect(f.host.saveProgress).toHaveBeenLastCalledWith(
      { version: 1, step: "accessibility", shortcut: "fn" },
      expect.any(AbortSignal),
    );
    await f.controller.next();
    expect(f.host.saveProgress).toHaveBeenLastCalledWith(
      { version: 1, step: "shortcut", shortcut: "fn" },
      expect.any(AbortSignal),
    );
    await f.controller.chooseShortcut("control+space");
    expect(f.host.saveProgress).toHaveBeenLastCalledWith(
      { version: 1, step: "shortcut", shortcut: "control+space" },
      expect.any(AbortSignal),
    );
    f.emit({ type: "key", shortcut: "control+space", phase: "down" });
    f.emit({ type: "key", shortcut: "control+space", phase: "up" });
    await f.controller.next();
    expect(f.host.saveProgress).toHaveBeenLastCalledWith(
      { version: 1, step: "practice", shortcut: "control+space" },
      expect.any(AbortSignal),
    );
    expect(f.controller.getSnapshot().step).toBe("practice");
    await f.controller.back();
    expect(f.host.saveProgress).toHaveBeenLastCalledWith(
      { version: 1, step: "shortcut", shortcut: "control+space" },
      expect.any(AbortSignal),
    );
    expect(f.controller.getSnapshot().step).toBe("shortcut");
  });
  it("keeps the current step and surfaces a retryable error when a progress write fails", async () => {
    const f = fixture();
    vi.mocked(f.host.saveProgress).mockRejectedValueOnce(new Error("Progress unavailable"));
    await f.controller.next();
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "welcome",
      error: "Progress unavailable",
      busy: false,
    });
    await f.controller.next();
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "microphone",
      error: null,
      busy: false,
    });
  });
  it("resets a restored later step to its missing prerequisite on a permission recheck", async () => {
    const f = fixture(undefined, { version: 1, step: "shortcut", shortcut: "fn" });
    f.host.checkPermissions = vi.fn(async () => ({
      microphone: "denied",
      accessibility: "granted",
      inputMonitoring: "granted",
    }));
    await f.controller.refreshPermissions();
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "microphone",
      shortcutTested: false,
      transcript: "",
    });
  });
  it("back from a completed restored setup returns to the shortcut for a fresh retake", async () => {
    const f = fixture(undefined, { version: 1, step: "complete", shortcut: "option+space" });
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "complete",
      registered: false,
      shortcutTested: false,
    });
    await f.controller.back();
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "shortcut",
      shortcut: "option+space",
      registered: false,
      shortcutTested: false,
    });
    await f.controller.chooseShortcut("option+space");
    expect(f.controller.getSnapshot().registered).toBe(true);
    f.controller.disconnect();
  });
  it("clears prior proof when retaking a just-completed setup", async () => {
    const f = fixture();
    await shortcutReady(f);
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("recording"));
    const attempt = vi.mocked(f.host.beginPractice).mock.calls[0]![0];
    f.emit({ type: "key", shortcut: "fn", phase: "up" });
    await vi.waitFor(() => expect(f.host.endPractice).toHaveBeenCalledOnce());
    f.emit({ type: "transcript", attempt, text: "A real result" });
    await f.controller.finish();
    expect(f.controller.getSnapshot()).toMatchObject({ step: "complete", shortcutTested: true });
    await f.controller.back();
    expect(f.controller.getSnapshot()).toMatchObject({
      step: "shortcut",
      registered: false,
      shortcutTested: false,
      transcript: "",
    });
    const preparations = vi.mocked(f.host.preparePractice).mock.calls.length;
    await f.controller.next();
    expect(vi.mocked(f.host.preparePractice).mock.calls.length).toBe(preparations);
    expect(f.controller.getSnapshot().step).toBe("shortcut");
    f.controller.disconnect();
  });
  it("cancels owned practice immediately when back is accepted while recording", async () => {
    const f = fixture();
    await shortcutReady(f);
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("recording"));
    const attempt = vi.mocked(f.host.beginPractice).mock.calls[0]![0];

    let resolveSave!: () => void;
    vi.mocked(f.host.saveProgress).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        }),
    );

    const backPromise = f.controller.back();
    expect(f.host.cancelPractice).toHaveBeenCalledWith(attempt);

    f.emit({ type: "key", shortcut: "fn", phase: "up" });
    f.emit({ type: "transcript", attempt, text: "Late transcript" });
    expect(f.controller.getSnapshot().transcript).toBe("");

    resolveSave();
    await backPromise;
    expect(f.controller.getSnapshot().step).toBe("shortcut");
    f.controller.disconnect();
  });
  it("keeps practice retryable with a cancelled attempt when the back save fails", async () => {
    const f = fixture();
    await shortcutReady(f);
    f.emit({ type: "key", shortcut: "fn", phase: "down" });
    await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("recording"));
    const attempt = vi.mocked(f.host.beginPractice).mock.calls[0]![0];

    vi.mocked(f.host.saveProgress).mockRejectedValueOnce(new Error("Progress unavailable"));
    await f.controller.back();

    expect(f.controller.getSnapshot()).toMatchObject({
      step: "practice",
      error: "Progress unavailable",
      busy: false,
      phase: "ready",
    });
    expect(f.host.cancelPractice).toHaveBeenCalledWith(attempt);

    f.emit({ type: "key", shortcut: "fn", phase: "up" });
    f.emit({ type: "transcript", attempt, text: "Late transcript" });
    expect(f.controller.getSnapshot().transcript).toBe("");

    f.controller.disconnect();
  });
});

describe("permission handoff feedback", () => {
  it("keeps a waiting state until polling sees the grant", async () => {
    const f = fixture();
    f.host.checkPermissions = vi.fn(async () => ({
      microphone: "granted",
      accessibility: "denied",
      inputMonitoring: "denied",
    }));
    await f.controller.requestPermission("accessibility");
    expect(f.controller.getSnapshot().permissionWaiting).toBe("accessibility");
    f.host.checkPermissions = vi.fn(async () => ({
      microphone: "granted",
      accessibility: "granted",
      inputMonitoring: "denied",
    }));
    await f.controller.refreshPermissions();
    expect(f.controller.getSnapshot().permissionWaiting).toBeNull();
    f.controller.disconnect();
  });
  it("shows an explicit recheck in flight and surfaces a failed handoff", async () => {
    const f = fixture();
    let resolve!: (value: VoiceSetupPermissions) => void;
    f.host.checkPermissions = vi.fn(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const pending = f.controller.recheckPermissions();
    expect(f.controller.getSnapshot().checkingPermissions).toBe(true);
    resolve({ microphone: "granted", accessibility: "granted", inputMonitoring: "granted" });
    await pending;
    expect(f.controller.getSnapshot().checkingPermissions).toBe(false);
    f.host.requestPermission = vi.fn(async () => {
      throw new Error("Could not open Accessibility settings");
    });
    await f.controller.requestPermission("accessibility");
    expect(f.controller.getSnapshot().permissionWaiting).toBeNull();
    expect(f.controller.getSnapshot().error).toContain("Could not open Accessibility settings");
    f.controller.disconnect();
  });
});

it("does not overwrite a newly granted permission with an older automatic read", async () => {
  const f = fixture();
  let resolveOld!: (value: VoiceSetupPermissions) => void;
  f.host.checkPermissions = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    )
    .mockResolvedValue({
      microphone: "granted",
      accessibility: "granted",
      inputMonitoring: "granted",
    });
  const oldRead = f.controller.refreshPermissions();
  await f.controller.requestPermission("accessibility");
  resolveOld({ microphone: "granted", accessibility: "denied", inputMonitoring: "denied" });
  await oldRead;
  expect(f.controller.getSnapshot().permissions.accessibility).toBe("granted");
  f.controller.disconnect();
});

it("ignores an older failed permission poll after a newer successful grant", async () => {
  const f = fixture();
  let rejectOld!: (error: Error) => void;
  f.host.checkPermissions = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectOld = reject;
        }),
    )
    .mockResolvedValue({
      microphone: "granted",
      accessibility: "granted",
      inputMonitoring: "granted",
    });
  const oldRead = f.controller.refreshPermissions();
  await f.controller.requestPermission("accessibility");
  rejectOld(new Error("Older native read failed"));
  await oldRead;
  expect(f.controller.getSnapshot().permissions.accessibility).toBe("granted");
  expect(f.controller.getSnapshot().error).toBeNull();
  f.controller.disconnect();
});

it("shows a final denied microphone result after the native prompt returns", async () => {
  const f = fixture();
  f.host.checkPermissions = vi.fn(async () => ({
    microphone: "denied",
    accessibility: "granted",
    inputMonitoring: "granted",
  }));
  await f.controller.requestPermission("microphone");
  expect(f.controller.getSnapshot().permissions.microphone).toBe("denied");
  expect(f.controller.getSnapshot().permissionWaiting).toBeNull();
  f.controller.disconnect();
});
it("manual recheck reports the current denial instead of remaining in waiting state", async () => {
  const f = fixture();
  f.host.checkPermissions = vi.fn(async () => ({
    microphone: "granted",
    accessibility: "denied",
    inputMonitoring: "denied",
  }));
  await f.controller.requestPermission("accessibility");
  expect(f.controller.getSnapshot().permissionWaiting).toBe("accessibility");
  await f.controller.recheckPermissions();
  expect(f.controller.getSnapshot().permissionWaiting).toBeNull();
  f.controller.disconnect();
});
