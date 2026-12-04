import type { CaptureHelperHost } from "./host.ts";

export type MeetingAudioLevels = {
  documentId: string;
  clientRecordingId: string;
  microphone: number;
  system: number;
  systemEnabled: boolean;
  microphoneMuted: boolean | null;
  systemMuted: boolean | null;
};

type NativeAudioLevels = {
  recordingId: string;
  microphone: number;
  system: number;
  systemEnabled: boolean;
  microphoneMuted: boolean | null;
  systemMuted: boolean | null;
};

export type AudioLevelsScheduler = {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(timer: unknown): void;
};

const MIN_PEAK = 200 / 32767;
const PEAK_DECAY = 0.27;
const EMIT_INTERVAL_MS = 100;

const defaultScheduler: AudioLevelsScheduler = {
  now: () => performance.now(),
  setTimeout: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    timer.unref?.();
    return timer;
  },
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

function parseNativeLevels(value: unknown): NativeAudioLevels | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const validRms = (level: unknown): level is number =>
    typeof level === "number" && Number.isFinite(level) && level >= 0 && level <= 1;
  const validMute = (muted: unknown): muted is boolean | null =>
    muted === null || typeof muted === "boolean";
  if (
    typeof raw.recordingId !== "string" ||
    !raw.recordingId ||
    raw.recordingId.length > 128 ||
    !validRms(raw.microphone) ||
    !validRms(raw.system) ||
    typeof raw.systemEnabled !== "boolean" ||
    (!raw.systemEnabled && raw.system !== 0) ||
    !validMute(raw.microphoneMuted) ||
    !validMute(raw.systemMuted)
  )
    return null;
  return {
    recordingId: raw.recordingId,
    microphone: raw.microphone,
    system: raw.system,
    systemEnabled: raw.systemEnabled,
    microphoneMuted: raw.microphoneMuted,
    systemMuted: raw.systemMuted,
  };
}

export const REMOTE_SILENCE_MS = 180_000;

/** Consumes owner-bound native capture events and emits a bounded paired meter stream. */
export function createMeetingAudioLevels(options: {
  host: CaptureHelperHost;
  documentId: string;
  isCurrent(recordingId: string): boolean;
  onLevels(levels: MeetingAudioLevels): void;
  onSilence?(recordingId: string): void;
  /** Nothing has played from the other side of the call for {@link REMOTE_SILENCE_MS}. */
  onRemoteSilence?(recordingId: string): void;
  onClear?(recordingId: string): void;
  scheduler?: AudioLevelsScheduler;
}): { start(recordingId: string): void; stop(): void } {
  const scheduler = options.scheduler ?? defaultScheduler;
  let recordingId: string | undefined;
  let lastDeliveryAt: number | undefined;
  let pending: NativeAudioLevels | undefined;
  let timer: unknown;
  let microphonePeak = MIN_PEAK;
  let systemPeak = MIN_PEAK;
  let disposed = false;
  let silenceSince: number | undefined;
  let silenceReported = false;
  let remoteSilenceSince: number | undefined;
  let remoteSilenceReported = false;

  const reset = () => {
    if (timer !== undefined) scheduler.clearTimeout(timer);
    timer = undefined;
    pending = undefined;
    recordingId = undefined;
    lastDeliveryAt = undefined;
    silenceSince = undefined;
    silenceReported = false;
    remoteSilenceSince = undefined;
    remoteSilenceReported = false;
    microphonePeak = MIN_PEAK;
    systemPeak = MIN_PEAK;
  };
  const stop = () => {
    if (disposed) return;
    disposed = true;
    reset();
    options.host.removeListener("capture.audio.levels", receive);
    options.host.removeListener("disconnected", disconnected);
  };
  const isCurrent = (id: string) => {
    try {
      return !disposed && recordingId === id && options.isCurrent(id);
    } catch {
      return false;
    }
  };
  const normalize = (sample: number, previousPeak: number) => {
    const peak = Math.max(MIN_PEAK, previousPeak * PEAK_DECAY, sample);
    return { normalized: sample / peak, peak };
  };
  const deliver = (sample: NativeAudioLevels, at: number) => {
    const id = recordingId;
    if (!id || sample.recordingId !== id) return;
    if (!isCurrent(id)) {
      stop();
      return;
    }
    const microphone = normalize(sample.microphone, microphonePeak);
    const system = normalize(sample.system, systemPeak);
    microphonePeak = microphone.peak;
    systemPeak = system.peak;
    // Use raw RMS: the visual meter normalizes even a quiet background hum to full scale.
    const silent = sample.microphone <= 0.002 && (!sample.systemEnabled || sample.system <= 0.002);
    if (!silent || (lastDeliveryAt !== undefined && at - lastDeliveryAt > 2000))
      silenceSince = undefined;
    if (silent) silenceSince ??= at;
    const remoteSilent = sample.systemEnabled && sample.system <= 0.002;
    if (!remoteSilent || (lastDeliveryAt !== undefined && at - lastDeliveryAt > 2000))
      remoteSilenceSince = undefined;
    if (remoteSilent) remoteSilenceSince ??= at;
    lastDeliveryAt = at;
    try {
      if (!silenceReported && silenceSince !== undefined && at - silenceSince >= 300_000) {
        silenceReported = true;
        options.onSilence?.(id);
      }
      if (
        !remoteSilenceReported &&
        remoteSilenceSince !== undefined &&
        at - remoteSilenceSince >= REMOTE_SILENCE_MS
      ) {
        remoteSilenceReported = true;
        options.onRemoteSilence?.(id);
      }
      options.onLevels({
        documentId: options.documentId,
        clientRecordingId: id,
        microphone: microphone.normalized,
        system: system.normalized,
        systemEnabled: sample.systemEnabled,
        microphoneMuted: sample.microphoneMuted,
        systemMuted: sample.systemMuted,
      });
    } catch {
      // A consumer callback cannot disrupt the native capture event stream.
    }
  };
  const flush = () => {
    timer = undefined;
    const sample = pending;
    pending = undefined;
    const id = recordingId;
    if (!sample || !id) return;
    if (!isCurrent(id)) {
      stop();
      return;
    }
    const elapsed = scheduler.now() - (lastDeliveryAt ?? scheduler.now());
    if (elapsed < EMIT_INTERVAL_MS) {
      pending = sample;
      timer = scheduler.setTimeout(flush, EMIT_INTERVAL_MS - elapsed);
      return;
    }
    deliver(sample, scheduler.now());
  };
  function receive(payload: unknown) {
    const id = recordingId;
    if (!id) return;
    if (!isCurrent(id)) {
      stop();
      return;
    }
    const sample = parseNativeLevels(payload);
    if (!sample || sample.recordingId !== id) return;
    const now = scheduler.now();
    const elapsed = lastDeliveryAt === undefined ? EMIT_INTERVAL_MS : now - lastDeliveryAt;
    if (elapsed >= EMIT_INTERVAL_MS) {
      if (timer !== undefined) scheduler.clearTimeout(timer);
      timer = undefined;
      pending = undefined;
      deliver(sample, now);
      return;
    }
    pending = sample;
    if (timer === undefined) {
      timer = scheduler.setTimeout(flush, EMIT_INTERVAL_MS - elapsed);
    }
  }
  function disconnected() {
    const id = recordingId;
    let clearCurrent = false;
    if (id) clearCurrent = isCurrent(id);
    stop();
    if (id && clearCurrent) {
      try {
        options.onClear?.(id);
      } catch {
        // A clear callback cannot disrupt capture shutdown.
      }
    }
  }
  options.host.on("capture.audio.levels", receive);
  options.host.on("disconnected", disconnected);

  return {
    start(id) {
      if (disposed || !id || id.length > 128) return;
      reset();
      recordingId = id;
    },
    stop,
  };
}
