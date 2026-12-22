// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- The loopback server is main-process only and tracks its own request lifetime.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

/** Loopback HTTP surface for the local speech-model runtime (RUNTIME-INTERFACE.md v1). */

export type VoiceRuntimeModelState = "missing" | "downloading" | "verifying" | "ready";
export type VoiceRuntimeModel = {
  id: string;
  state: VoiceRuntimeModelState;
  bytes: number;
  downloadedBytes: number;
  license: string;
};
export type VoiceRuntimeTimings = { queueMs: number; transcribeMs: number; totalMs: number };
export type VoiceRuntimeTranscriptionResult = {
  text: string;
  model: string;
  language: string;
};
export type VoiceRuntimeTranscription = VoiceRuntimeTranscriptionResult & {
  timings: VoiceRuntimeTimings;
};
export type VoiceRuntimeTranscribeInput = {
  audio: Buffer;
  format: "wav" | "pcm";
  sampleRate?: number;
  channels: number;
  language: string;
  model: string;
};
export type VoiceRuntimeProvider = {
  busy(): boolean;
  defaultModel(): string;
  models(): VoiceRuntimeModel[] | Promise<VoiceRuntimeModel[]>;
  prepare(id: string, signal: AbortSignal): Promise<void>;
  transcribe(
    input: VoiceRuntimeTranscribeInput,
    signal: AbortSignal,
  ): Promise<VoiceRuntimeTranscriptionResult>;
};

export type VoiceRuntimeErrorCode = "model-missing" | "busy" | "too-long" | "internal";

/** The four public error codes (RUNTIME-INTERFACE.md §5); anything else is `internal`. */
export class VoiceRuntimeError extends Error {
  readonly code: VoiceRuntimeErrorCode;
  readonly detail: string | undefined;
  constructor(code: VoiceRuntimeErrorCode, message: string, detail?: string) {
    super(message);
    this.name = "VoiceRuntimeError";
    this.code = code;
    this.detail = detail;
  }
}

const STATUS: Record<VoiceRuntimeErrorCode, number> = {
  "model-missing": 409,
  busy: 409,
  "too-long": 413,
  internal: 500,
};

const MAX_AUDIO_BYTES = 64 * 1024 * 1024;
const MIN_SAMPLE_RATE = 8_000;
const MAX_SAMPLE_RATE = 192_000;
const MAX_CHANNELS = 8;
const MAX_LANGUAGE = 64;
const MAX_MODEL = 128;

function respond(res: NodeHttp.ServerResponse, status: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(payload.length),
    "cache-control": "no-store",
  });
  res.end(payload);
}

/** Prefer a thrown error's own `code` (LocalSpeechError, helper codes) over its class name. */
function detailOf(error: unknown): string | undefined {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string" &&
    (error as { code: string }).code.length <= 64
  )
    return (error as { code: string }).code;
  return error instanceof Error ? error.name : undefined;
}

function fail(res: NodeHttp.ServerResponse, error: unknown): void {
  const runtime =
    error instanceof VoiceRuntimeError
      ? error
      : new VoiceRuntimeError("internal", "Local transcription failed", detailOf(error));
  respond(res, STATUS[runtime.code], {
    error: {
      code: runtime.code,
      message: runtime.message,
      ...(runtime.detail ? { detail: runtime.detail } : {}),
    },
  });
}

async function readBody(request: NodeHttp.IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw new VoiceRuntimeError("too-long", "The recording is too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function parseInteger(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new VoiceRuntimeError("internal", `Invalid ${name}`, "INVALID_REQUEST");
  return value;
}

function parseTranscribeBody(
  value: unknown,
  models: VoiceRuntimeModel[],
  maxAudioBytes: number,
): VoiceRuntimeTranscribeInput {
  if (!value || typeof value !== "object")
    throw new VoiceRuntimeError("internal", "Invalid request body", "INVALID_REQUEST");
  const body = value as Record<string, unknown>;
  if (typeof body.audio !== "string" || body.audio.length === 0)
    throw new VoiceRuntimeError("internal", "Invalid request body", "INVALID_REQUEST");
  const audio = Buffer.from(body.audio, "base64");
  if (audio.length === 0)
    throw new VoiceRuntimeError("internal", "Invalid request body", "INVALID_AUDIO");
  if (audio.length > maxAudioBytes)
    throw new VoiceRuntimeError("too-long", "The recording is over the 64 MiB limit");
  const format = body.format ?? "wav";
  if (format !== "wav" && format !== "pcm")
    throw new VoiceRuntimeError("internal", "Invalid request body", "INVALID_REQUEST");
  const sampleRate = parseInteger(body.sampleRate, "sampleRate");
  if (sampleRate !== undefined && (sampleRate < MIN_SAMPLE_RATE || sampleRate > MAX_SAMPLE_RATE))
    throw new VoiceRuntimeError("internal", "Invalid sample rate", "INVALID_AUDIO");
  if (format === "pcm" && sampleRate === undefined)
    throw new VoiceRuntimeError("internal", "Raw PCM needs a sample rate", "INVALID_AUDIO");
  const channels = parseInteger(body.channels, "channels") ?? 1;
  if (channels < 1 || channels > MAX_CHANNELS)
    throw new VoiceRuntimeError("internal", "Invalid channel count", "INVALID_AUDIO");
  const language = typeof body.language === "string" && body.language ? body.language : "en";
  if (language.length > MAX_LANGUAGE)
    throw new VoiceRuntimeError("internal", "Invalid language hint", "INVALID_LANGUAGE");
  const model = typeof body.model === "string" && body.model ? body.model : "";
  if (model.length > MAX_MODEL)
    throw new VoiceRuntimeError("internal", "Invalid model id", "INVALID_REQUEST");
  if (model && !models.some((entry) => entry.id === model))
    throw new VoiceRuntimeError("model-missing", "This local speech model is not available");
  return {
    audio,
    format,
    ...(sampleRate === undefined ? {} : { sampleRate }),
    channels,
    language,
    model,
  };
}

export type VoiceRuntimeServer = {
  url: string;
  token: string;
  descriptorPath: string;
  close(): Promise<void>;
};

/**
 * Bind a loopback server to an ephemeral 127.0.0.1 port and publish the descriptor
 * the clients read (`RUNTIME-INTERFACE.md` §2). The caller owns the provider.
 */
export async function createVoiceRuntimeServer(options: {
  provider: VoiceRuntimeProvider;
  directory: string;
  token?: string;
  maxAudioBytes?: number;
}): Promise<VoiceRuntimeServer> {
  const token = options.token ?? NodeCrypto.randomBytes(32).toString("base64url");
  const maxAudioBytes = options.maxAudioBytes ?? MAX_AUDIO_BYTES;
  const bodyLimit = Math.ceil(maxAudioBytes / 3) * 4 + 4096;
  const active = new Set<AbortController>();
  const server = NodeHttp.createServer((request, response) => {
    void (async () => {
      const controller = new AbortController();
      active.add(controller);
      request.once("close", () => controller.abort());
      try {
        if (request.headers.authorization !== `Bearer ${token}`) {
          respond(response, 401, {
            error: { code: "unauthorized", message: "Missing or invalid runtime token" },
          });
          return;
        }
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const method = request.method ?? "GET";
        if (method === "GET" && url.pathname === "/v1/health") {
          respond(response, 200, {
            status: "ok",
            version: 1,
            busy: options.provider.busy(),
            defaultModel: options.provider.defaultModel(),
          });
          return;
        }
        if (method === "GET" && url.pathname === "/v1/models") {
          respond(response, 200, {
            default: options.provider.defaultModel(),
            models: await options.provider.models(),
          });
          return;
        }
        const prepare = /^\/v1\/models\/([^/]+)\/prepare$/.exec(url.pathname);
        if (method === "POST" && prepare) {
          const id = decodeURIComponent(prepare[1] ?? "");
          const models = await options.provider.models();
          if (!models.some((entry) => entry.id === id))
            throw new VoiceRuntimeError(
              "model-missing",
              "This local speech model is not available",
            );
          await options.provider.prepare(id, controller.signal);
          respond(response, 202, {
            model: models.find((entry) => entry.id === id),
          });
          return;
        }
        if (method === "POST" && url.pathname === "/v1/transcribe") {
          if (options.provider.busy())
            throw new VoiceRuntimeError("busy", "A transcription is already running");
          const raw = await readBody(request, bodyLimit);
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw.toString("utf8"));
          } catch {
            throw new VoiceRuntimeError("internal", "Invalid request body", "INVALID_REQUEST");
          }
          const input = parseTranscribeBody(parsed, await options.provider.models(), maxAudioBytes);
          const started = Date.now();
          const result = await options.provider.transcribe(input, controller.signal);
          const transcribeMs = Date.now() - started;
          respond(response, 200, {
            ...result,
            timings: { queueMs: 0, transcribeMs, totalMs: transcribeMs },
          });
          return;
        }
        respond(response, 404, {
          error: { code: "internal", message: "Unknown runtime route", detail: "NOT_FOUND" },
        });
      } catch (error) {
        if (!response.headersSent) fail(response, error);
      } finally {
        active.delete(controller);
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Local speech runtime did not bind a port");
  const url = `http://127.0.0.1:${address.port}`;
  await NodeFSP.mkdir(options.directory, { recursive: true, mode: 0o700 });
  const descriptorPath = NodePath.join(options.directory, "voice-runtime.json");
  const temporary = `${descriptorPath}.${process.pid}.tmp`;
  await NodeFSP.writeFile(
    temporary,
    JSON.stringify({
      version: 1,
      url,
      token,
      pid: process.pid,
      startedAt: new Date().toISOString(),
    }),
    { mode: 0o600 },
  );
  await NodeFSP.rename(temporary, descriptorPath);
  return {
    url,
    token,
    descriptorPath,
    async close() {
      for (const controller of active) controller.abort();
      active.clear();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      // Only remove our own descriptor; a replacement runtime may already own the file.
      try {
        const current: unknown = JSON.parse(await NodeFSP.readFile(descriptorPath, "utf8"));
        if (
          current &&
          typeof current === "object" &&
          (current as { token?: unknown }).token === token
        )
          await NodeFSP.rm(descriptorPath, { force: true });
      } catch {
        // Descriptor already gone or unreadable; nothing to clean up.
      }
    },
  };
}
