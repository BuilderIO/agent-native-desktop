import { describe, expect, it, vi } from "vite-plus/test";
import { VoiceOnboardingController, type VoiceSetupHost, type VoiceSetupEvent } from "./onboarding";

function fixture(now?: () => number) {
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
    subscribe: (listener) => {
      emit = listener;
      return () => {
        emit = () => {};
      };
    },
  };
  const controller = new VoiceOnboardingController(host, now);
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
    f.controller.back();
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
  it("background permission refresh does not erase a registration error", async () => {
    const f = fixture();
    await shortcutReady(f);
    f.controller.back();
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
});
