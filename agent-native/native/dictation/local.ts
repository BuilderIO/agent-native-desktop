import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";

export class LocalSpeechError extends Error {
  readonly code: string;
  constructor(code: string) {
    const message =
      code === "UNSUPPORTED_LANGUAGE"
        ? "The selected model does not support this speech language"
        : code === "INVALID_LANGUAGE"
          ? "Choose a valid speech language hint"
          : code === "VAD_FAILED"
            ? "Speech detection failed"
            : code === "INVALID_AUDIO"
              ? "The microphone recording could not be read"
              : "Local transcription failed";
    super(message);
    this.code = code;
  }
}

export type LocalAudioInput = {
  audio: Buffer;
  format: "wav" | "pcm";
  sampleRate?: number;
  channels: number;
  language: string;
};

/** Wrap raw little-endian float32 samples in a mono/stereo WAV container. */
export function wrapPcmAudio(data: Buffer, sampleRate: number, channels: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(3, 20); // IEEE float
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 4, 28);
  header.writeUInt16LE(channels * 4, 32);
  header.writeUInt16LE(32, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export type LocalEngineOptions = {
  helperPath: string;
  modelPath(signal: AbortSignal): Promise<string>;
  vadPath?(signal: AbortSignal): Promise<string>;
  idleMs?: number;
  timeoutMs?: number;
  prepareTimeoutMs?: number;
};

export function createLocalVoiceEngine(options: LocalEngineOptions) {
  let child: NodeChildProcess.ChildProcessWithoutNullStreams | undefined;
  let starting: Promise<void> | undefined;
  let loading: AbortController | undefined;
  let rejectReady: ((error: Error) => void) | undefined;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let busy = false;
  let pending: { id: string; resolve(text: string): void; reject(error: Error): void } | undefined;
  const stop = (error = new Error("Local speech engine stopped")) => {
    if (idleTimer) clearTimeout(idleTimer);
    if (readyTimer) clearTimeout(readyTimer);
    idleTimer = undefined;
    readyTimer = undefined;
    loading?.abort(error);
    loading = undefined;
    const owner = child;
    child = undefined;
    starting = undefined;
    rejectReady?.(error);
    rejectReady = undefined;
    pending?.reject(error);
    pending = undefined;
    owner?.kill();
  };
  const idle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => stop(), options.idleMs ?? 300_000);
    idleTimer.unref();
  };
  const ready = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (closed) throw new Error("Local speech engine closed");
    if (starting) {
      const shared = starting;
      return new Promise<void>((resolve, reject) => {
        const abort = () => reject(new Error("Local speech load cancelled"));
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
        void shared.then(
          () => {
            signal.removeEventListener("abort", abort);
            if (!signal.aborted) resolve();
          },
          (error) => {
            signal.removeEventListener("abort", abort);
            reject(error);
          },
        );
      });
    }
    const controller = new AbortController();
    loading = controller;
    const combined = AbortSignal.any([
      signal,
      controller.signal,
      AbortSignal.timeout(options.prepareTimeoutMs ?? 1_800_000),
    ]);
    const interrupted = () => stop(new Error("Local speech load cancelled"));
    combined.addEventListener("abort", interrupted, { once: true });
    const load = async () => {
      const paths = await new Promise<[string, string | undefined]>((resolve, reject) => {
        const aborted = () => reject(new Error("Local speech load cancelled"));
        combined.addEventListener("abort", aborted, { once: true });
        if (combined.aborted) {
          aborted();
          return;
        }
        void NodeFSP.access(options.helperPath, NodeFS.constants.X_OK)
          .then(() => {
            combined.throwIfAborted();
            return Promise.all([options.modelPath(combined), options.vadPath?.(combined)]);
          })
          .then(resolve, reject)
          .finally(() => combined.removeEventListener("abort", aborted));
      });
      combined.throwIfAborted();
      if (closed) throw new Error("Local speech engine closed");
      await new Promise<void>((resolve, reject) => {
        rejectReady = reject;
        const owner = NodeChildProcess.spawn(
          options.helperPath,
          paths.filter((file): file is string => file !== undefined),
          {
            stdio: ["pipe", "pipe", "pipe"],
            env: { PATH: "/usr/bin:/bin", TMPDIR: NodeOS.tmpdir() },
            windowsHide: true,
          },
        );
        child = owner;
        let buffer = "";
        owner.stdout.setEncoding("utf8");
        owner.stdout.on("data", (chunk: string) => {
          if (child !== owner) return;
          buffer += chunk;
          if (buffer.length > 256_000) return stop(new Error("Invalid local speech response"));
          let newline: number;
          while ((newline = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            let value: unknown;
            try {
              value = JSON.parse(line);
            } catch {
              stop(new Error("Invalid local speech response"));
              return;
            }
            if (!value || typeof value !== "object") {
              stop(new Error("Invalid local speech response"));
              return;
            }
            if ("event" in value && value.event === "ready") {
              if (readyTimer) clearTimeout(readyTimer);
              rejectReady = undefined;
              resolve();
            } else if ("id" in value && value.id === pending?.id) {
              const request = pending;
              pending = undefined;
              if (request && "text" in value && typeof value.text === "string")
                request.resolve(value.text);
              else {
                const code =
                  "error" in value &&
                  typeof value.error === "string" &&
                  [
                    "UNSUPPORTED_LANGUAGE",
                    "INVALID_LANGUAGE",
                    "VAD_FAILED",
                    "INVALID_AUDIO",
                  ].includes(value.error)
                    ? value.error
                    : "TRANSCRIPTION_FAILED";
                request?.reject(new LocalSpeechError(code));
              }
            } else {
              stop(new Error("Invalid local speech response"));
              return;
            }
          }
        });
        owner.stderr.resume();
        owner.on("error", () => {
          if (child === owner) stop(new Error("Local speech helper unavailable"));
        });
        owner.stdin.on("error", () => {
          if (child === owner) stop(new Error("Local speech helper unavailable"));
        });
        owner.on("close", () => {
          if (child === owner) stop(new Error("Local speech helper exited"));
        });
        readyTimer = setTimeout(
          () => stop(new Error("Local speech model load timed out")),
          options.timeoutMs ?? 120_000,
        );
      });
    };
    starting = load();
    const current = starting;
    try {
      await current;
    } catch (failure) {
      if (starting === current) stop();
      throw failure;
    } finally {
      combined.removeEventListener("abort", interrupted);
      if (loading === controller) loading = undefined;
    }
  };
  const transcribe = async (
    audioPath: string,
    signal: AbortSignal,
    language = "en",
  ): Promise<string> => {
    if (busy) throw new Error("Local speech engine busy");
    busy = true;
    if (idleTimer) clearTimeout(idleTimer);
    const abort = () => stop(new Error("Local transcription cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await ready(signal);
      signal.throwIfAborted();
      const owner = child;
      if (!owner) throw new Error("Local speech engine unavailable");
      return await new Promise<string>((resolve, reject) => {
        const id = NodeCrypto.randomUUID();
        pending = { id, resolve, reject };
        timer = setTimeout(
          () => stop(new Error("Local transcription timed out")),
          options.timeoutMs ?? 120_000,
        );
        owner.stdin.write(JSON.stringify({ id, audioPath, language }) + "\n");
      });
    } finally {
      if (timer) clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      busy = false;
      if (child) idle();
    }
  };
  const transcribeBytes = async (input: LocalAudioInput, signal: AbortSignal): Promise<string> => {
    if (closed) throw new Error("Local speech engine closed");
    if (input.format === "pcm" && input.sampleRate === undefined)
      throw new Error("Raw PCM needs a sample rate");
    const bytes =
      input.format === "pcm"
        ? wrapPcmAudio(input.audio, input.sampleRate ?? 16_000, input.channels)
        : input.audio;
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "local-speech-"));
    const file = NodePath.join(directory, "audio.wav");
    try {
      await NodeFSP.writeFile(file, bytes, { mode: 0o600 });
      return await transcribe(file, signal, input.language);
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  };
  return {
    transcribe,
    transcribeBytes,
    busy: () => busy,
    async warm(signal: AbortSignal) {
      await ready(signal);
      if (!busy) idle();
    },
    async dispose() {
      closed = true;
      stop();
    },
  };
}
