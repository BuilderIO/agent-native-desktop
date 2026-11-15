export type VoiceSetupPermission = "microphone" | "accessibility" | "inputMonitoring";
export type VoiceSetupPermissions = Record<
  VoiceSetupPermission,
  "granted" | "denied" | "unknown" | "unavailable"
>;
export type VoiceSetupShortcut = "fn" | "control+space" | "option+space";
export type VoiceSetupStep = "welcome" | "microphone" | "accessibility" | "shortcut" | "practice";
export type VoiceSetupSavedStep = VoiceSetupStep | "complete";
/** Screen and shortcut the native setup owner reports when reopening an existing setup record. */
export type VoiceSetupProgress = {
  version: 1;
  step: VoiceSetupSavedStep;
  shortcut: VoiceSetupShortcut;
};
/** Navigation boundary the renderer persists; `complete` stays reserved for a real completion. */
export type VoiceSetupSavedProgress = {
  version: 1;
  step: VoiceSetupStep;
  shortcut: VoiceSetupShortcut;
};
export type VoiceSetupEvent =
  | {
      type: "modelProgress";
      modelId: string;
      state: "downloading" | "verifying" | "ready";
      downloadedBytes?: number;
      totalBytes?: number;
    }
  | { type: "key"; shortcut: VoiceSetupShortcut; phase: "down" | "up" }
  | { type: "transcript"; attempt: string; text: string }
  | { type: "error"; attempt: string; message: string };
export interface VoiceSetupHost {
  checkPermissions(signal: AbortSignal): Promise<VoiceSetupPermissions>;
  requestPermission(permission: VoiceSetupPermission, signal: AbortSignal): Promise<void>;
  registerShortcut(shortcut: VoiceSetupShortcut, signal: AbortSignal): Promise<void>;
  preparePractice(shortcut: VoiceSetupShortcut, signal: AbortSignal): Promise<void>;
  beginPractice(attempt: string, signal: AbortSignal): Promise<void>;
  endPractice(attempt: string, signal: AbortSignal): Promise<void>;
  cancelPractice(attempt: string): Promise<void>;
  saveCompletion(
    value: { version: 1; shortcut: VoiceSetupShortcut },
    signal: AbortSignal,
  ): Promise<void>;
  saveProgress(value: VoiceSetupSavedProgress, signal: AbortSignal): Promise<void>;
  subscribe(listener: (event: VoiceSetupEvent) => void): () => void;
}
export type VoiceSetupSnapshot = {
  step: VoiceSetupSavedStep;
  permissions: VoiceSetupPermissions;
  shortcut: VoiceSetupShortcut;
  registered: boolean;
  shortcutTested: boolean;
  keyHeld: boolean;
  phase: "ready" | "starting" | "recording" | "transcribing" | "error";
  transcript: string;
  speakingWordsPerMinute: number | null;
  busy: boolean;
  permissionWaiting: VoiceSetupPermission | null;
  checkingPermissions: boolean;
  preparing: boolean;
  modelProgress: Extract<VoiceSetupEvent, { type: "modelProgress" }> | null;
  error: string | null;
};
const granted = (permissions: VoiceSetupPermissions) =>
  Object.values(permissions).every((state) => state === "granted");

export class VoiceOnboardingController {
  private state: VoiceSetupSnapshot = {
    step: "welcome",
    permissions: { microphone: "unknown", accessibility: "unknown", inputMonitoring: "unknown" },
    shortcut: "fn",
    registered: false,
    shortcutTested: false,
    keyHeld: false,
    phase: "ready",
    transcript: "",
    speakingWordsPerMinute: null,
    busy: false,
    permissionWaiting: null,
    checkingPermissions: false,
    preparing: false,
    modelProgress: null,
    error: null,
  };
  private listeners = new Set<() => void>();
  private unsubscribe: (() => void) | undefined;
  private lifetime = new AbortController();
  private attempt: string | undefined;
  private starting: Promise<void> | undefined;
  private pressSeen = false;
  private refreshing = false;
  private permissionReadGeneration = 0;
  private connected = false;
  private transcriptTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly host: VoiceSetupHost;
  private readonly now: () => number;
  private recordingStarted: number | undefined;
  private recordingDuration = 0;
  constructor(
    host: VoiceSetupHost,
    now: () => number = () => performance.now(),
    progress?: VoiceSetupProgress | null,
  ) {
    this.host = host;
    this.now = now;
    if (progress) {
      this.state = {
        ...this.state,
        // A saved practice step resumes at the shortcut so the real held key is proven again.
        step: progress.step === "practice" ? "shortcut" : progress.step,
        shortcut: progress.shortcut,
      };
    }
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(patch: Partial<VoiceSetupSnapshot>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  connect = () => {
    if (this.connected) return;
    this.connected = true;
    this.lifetime = new AbortController();
    this.unsubscribe = this.host.subscribe(this.onEvent);
  };
  disconnect = () => {
    this.connected = false;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.lifetime.abort();
    this.permissionReadGeneration++;
    this.refreshing = false;
    this.cancel();
    this.update({
      busy: false,
      permissionWaiting: null,
      checkingPermissions: false,
      preparing: false,
      modelProgress: null,
      registered: false,
      shortcutTested: false,
    });
  };
  private async bounded<T>(
    action: (signal: AbortSignal) => Promise<T>,
    timeoutMs = 12000,
  ): Promise<T> {
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(timeoutMs)]);
    signal.throwIfAborted();
    let abort = () => {};
    try {
      const result = await Promise.race([
        action(signal),
        new Promise<never>((_resolve, reject) => {
          abort = () => reject(new Error("Voice setup timed out or was closed. Try again."));
          signal.addEventListener("abort", abort, { once: true });
        }),
      ]);
      signal.throwIfAborted();
      return result;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  private async run(action: () => Promise<void>, clearError = true) {
    if (!this.connected || this.state.busy) return;
    const lifetime = this.lifetime;
    this.update({ busy: true, ...(clearError ? { error: null } : {}) });
    try {
      await action();
    } catch (error) {
      if (!lifetime.signal.aborted)
        this.update({
          error: error instanceof Error ? error.message : "Voice setup failed. Try again.",
        });
    } finally {
      if (!lifetime.signal.aborted) this.update({ busy: false });
    }
  }
  private async persist(step: VoiceSetupStep, shortcut: VoiceSetupShortcut = this.state.shortcut) {
    await this.bounded((signal) => this.host.saveProgress({ version: 1, step, shortcut }, signal));
  }
  private async check() {
    const generation = ++this.permissionReadGeneration;
    let permissions: VoiceSetupPermissions;
    try {
      permissions = await this.bounded((signal) => this.host.checkPermissions(signal));
    } catch (error) {
      if (generation !== this.permissionReadGeneration) return;
      throw error;
    }
    this.lifetime.signal.throwIfAborted();
    if (generation !== this.permissionReadGeneration) return;
    this.update({
      permissions,
      ...(this.state.permissionWaiting && permissions[this.state.permissionWaiting] === "granted"
        ? { permissionWaiting: null }
        : {}),
    });
    if (!granted(permissions) && ["shortcut", "practice", "complete"].includes(this.state.step)) {
      this.cancel();
      this.update({
        step: permissions.microphone !== "granted" ? "microphone" : "accessibility",
        shortcutTested: false,
        transcript: "",
        speakingWordsPerMinute: null,
      });
    }
  }
  // Automatic permission reads (mount, window focus and the two-second poll) must never lock the
  // first screen: `busy` drives the primary button, so routing them through `run` showed a
  // disabled "Checking…" until a slow native probe returned. User actions still take `run`, and a
  // concurrent read is coalesced rather than stacking.
  refreshPermissions = async () => {
    if (!this.connected || this.state.busy || this.refreshing) return;
    const lifetime = this.lifetime;
    this.refreshing = true;
    try {
      await this.check();
    } catch (error) {
      if (!lifetime.signal.aborted) {
        this.cancel();
        this.update({
          permissions: {
            microphone: "unknown",
            accessibility: "unknown",
            inputMonitoring: "unknown",
          },
          shortcutTested: false,
          transcript: "",
          speakingWordsPerMinute: null,
          error: error instanceof Error ? error.message : "Voice setup failed. Try again.",
        });
      }
    } finally {
      if (this.lifetime === lifetime) this.refreshing = false;
    }
  };
  recheckPermissions = () =>
    this.run(async () => {
      this.update({ checkingPermissions: true, permissionWaiting: null });
      try {
        await this.check();
      } finally {
        if (!this.lifetime.signal.aborted) this.update({ checkingPermissions: false });
      }
    });
  requestPermission = (permission: VoiceSetupPermission) =>
    this.run(async () => {
      const lifetime = this.lifetime;
      this.update({ permissionWaiting: permission });
      try {
        await this.bounded((signal) => this.host.requestPermission(permission, signal));
        await this.check();
        lifetime.signal.throwIfAborted();
        if (permission === "microphone") this.update({ permissionWaiting: null });
      } catch (error) {
        if (!lifetime.signal.aborted) this.update({ permissionWaiting: null });
        throw error;
      }
    });
  next = () =>
    this.run(async () => {
      const step = this.state.step;
      await this.check();
      if (step === "welcome") {
        await this.persist("microphone");
        this.lifetime.signal.throwIfAborted();
        this.update({ step: "microphone" });
      } else if (step === "microphone" && this.state.permissions.microphone === "granted") {
        await this.persist("accessibility");
        this.lifetime.signal.throwIfAborted();
        this.update({ step: "accessibility" });
      } else if (step === "accessibility" && granted(this.state.permissions)) {
        await this.persist("shortcut");
        this.lifetime.signal.throwIfAborted();
        this.update({ step: "shortcut" });
      } else if (
        step === "shortcut" &&
        this.state.step === step &&
        this.state.registered &&
        this.state.shortcutTested
      ) {
        this.update({ preparing: true, modelProgress: null });
        try {
          await this.bounded(
            (signal) => this.host.preparePractice(this.state.shortcut, signal),
            600000,
          );
          await this.check();
          if (granted(this.state.permissions) && this.state.shortcutTested) {
            await this.persist("practice");
            this.lifetime.signal.throwIfAborted();
            this.update({ step: "practice" });
          }
        } finally {
          this.update({ preparing: false, modelProgress: null });
        }
      }
    });
  back = () =>
    this.run(async () => {
      const restarting = this.state.step === "complete";
      const previous = {
        microphone: "welcome",
        accessibility: "microphone",
        shortcut: "accessibility",
        practice: "shortcut",
        complete: "shortcut",
        welcome: "welcome",
      } as const;
      const target = previous[this.state.step];
      this.cancel();
      if (target !== this.state.step) await this.persist(target);
      this.lifetime.signal.throwIfAborted();
      this.update({
        step: target,
        error: null,
        ...(restarting
          ? {
              registered: false,
              shortcutTested: false,
              transcript: "",
              speakingWordsPerMinute: null,
            }
          : {}),
      });
    });
  chooseShortcut = (shortcut: VoiceSetupShortcut) =>
    this.run(async () => {
      if (this.state.step !== "shortcut") return;
      this.pressSeen = false;
      await this.persist("shortcut", shortcut);
      this.lifetime.signal.throwIfAborted();
      this.update({
        shortcut,
        registered: false,
        shortcutTested: false,
        keyHeld: false,
        transcript: "",
        speakingWordsPerMinute: null,
      });
      await this.check();
      if (!granted(this.state.permissions)) return;
      await this.bounded((signal) => this.host.registerShortcut(shortcut, signal));
      this.lifetime.signal.throwIfAborted();
      this.update({ registered: true });
    });
  private onEvent = (event: VoiceSetupEvent) => {
    if (!this.connected) return;
    if (event.type === "modelProgress") {
      if (this.state.preparing) this.update({ modelProgress: event });
      return;
    }
    if (event.type !== "key") {
      if (event.attempt !== this.attempt || this.state.step !== "practice") return;
      if (event.type === "transcript" && this.state.phase === "transcribing") {
        this.attempt = undefined;
        clearTimeout(this.transcriptTimer);
        const transcript = event.text.trim();
        this.update({
          transcript,
          speakingWordsPerMinute:
            transcript && this.recordingDuration >= 1000
              ? Math.round((transcript.split(/\s+/u).length * 60000) / this.recordingDuration)
              : null,
          phase: transcript ? "ready" : "error",
          error: transcript ? null : "No speech was detected. Hold the shortcut and try again.",
        });
      } else if (event.type === "error") {
        this.cancel();
        this.update({ phase: "error", error: event.message });
      }
      return;
    }
    if (event.shortcut !== this.state.shortcut || !this.state.registered) return;
    if (this.state.step === "shortcut") {
      if (event.phase === "down") this.pressSeen = true;
      this.update({
        keyHeld: event.phase === "down",
        shortcutTested: event.phase === "up" && this.pressSeen ? true : this.state.shortcutTested,
      });
      if (event.phase === "up") this.pressSeen = false;
    } else if (this.state.step === "practice") {
      if (event.phase === "down" && !this.attempt && !this.state.busy) {
        const attempt = crypto.randomUUID();
        this.attempt = attempt;
        this.recordingStarted = undefined;
        this.recordingDuration = 0;
        this.update({
          keyHeld: true,
          phase: "starting",
          transcript: "",
          speakingWordsPerMinute: null,
          error: null,
        });
        this.starting = this.bounded((signal) => this.host.beginPractice(attempt, signal))
          .then(() => {
            if (this.attempt === attempt && this.connected) {
              if (this.state.keyHeld) this.recordingStarted = this.now();
              this.update({ phase: "recording" });
            }
          })
          .catch((error: unknown) => {
            if (this.attempt !== attempt) return;
            this.cancel();
            this.update({
              phase: "error",
              error: error instanceof Error ? error.message : "Microphone unavailable. Try again.",
            });
          });
      } else if (event.phase === "up" && this.attempt && this.state.keyHeld) {
        const attempt = this.attempt;
        this.recordingDuration =
          this.recordingStarted === undefined ? 0 : Math.max(0, this.now() - this.recordingStarted);
        this.recordingStarted = undefined;
        this.update({ keyHeld: false });
        void this.starting?.then(async () => {
          if (this.attempt !== attempt || !this.connected) return;
          this.update({ phase: "transcribing" });
          this.transcriptTimer = setTimeout(() => {
            if (this.attempt !== attempt) return;
            this.cancel();
            this.update({
              phase: "error",
              error: "No transcript arrived. Hold the shortcut to try again.",
            });
          }, 12000);
          try {
            await this.bounded((signal) => this.host.endPractice(attempt, signal));
          } catch (error) {
            if (this.attempt !== attempt) return;
            this.cancel();
            this.update({
              phase: "error",
              error: error instanceof Error ? error.message : "Transcription failed. Try again.",
            });
          }
        });
      }
    }
  };
  cancel = () => {
    const attempt = this.attempt;
    clearTimeout(this.transcriptTimer);
    this.attempt = undefined;
    this.recordingStarted = undefined;
    this.recordingDuration = 0;
    this.pressSeen = false;
    if (attempt)
      void this.host.cancelPractice(attempt).catch(() => {
        if (this.connected && !this.attempt)
          this.update({
            phase: "error",
            error: "Could not stop the practice session. Close voice setup and try again.",
          });
      });
    this.update({ keyHeld: false, phase: "ready" });
  };
  finish = () =>
    this.run(async () => {
      if (this.state.step !== "practice" || !this.state.transcript || this.attempt) return;
      await this.check();
      if (!granted(this.state.permissions) || !this.state.shortcutTested) return;
      await this.bounded(
        (signal) => this.host.saveCompletion({ version: 1, shortcut: this.state.shortcut }, signal),
        120000,
      );
      this.lifetime.signal.throwIfAborted();
      this.update({ step: "complete" });
    });
}
