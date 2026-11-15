import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  createVoiceRuntimeServer,
  VoiceRuntimeError,
  type VoiceRuntimeProvider,
  type VoiceRuntimeServer,
} from "./http.ts";
import { LocalSpeechError } from "./local.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function provider(overrides: Partial<VoiceRuntimeProvider> = {}): VoiceRuntimeProvider {
  return {
    busy: () => false,
    defaultModel: () => "parakeet-v3",
    models: () => [
      { id: "parakeet-v3", state: "ready", bytes: 10, downloadedBytes: 10, license: "CC-BY-4.0" },
      { id: "cohere", state: "missing", bytes: 20, downloadedBytes: 0, license: "Apache-2.0" },
    ],
    prepare: async () => {},
    transcribe: async (input) => ({
      text: "hello world",
      model: input.model || "parakeet-v3",
      language: input.language,
    }),
    ...overrides,
  };
}

async function start(
  options: { provider?: VoiceRuntimeProvider; maxAudioBytes?: number } = {},
): Promise<VoiceRuntimeServer> {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-http-"));
  const server = await createVoiceRuntimeServer({
    provider: options.provider ?? provider(),
    directory,
    token: "test-token",
    ...(options.maxAudioBytes === undefined ? {} : { maxAudioBytes: options.maxAudioBytes }),
  });
  cleanups.push(async () => {
    await server.close();
    await NodeFSP.rm(directory, { recursive: true, force: true });
  });
  return server;
}

const call = (server: VoiceRuntimeServer, path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${server.token}`);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return fetch(`${server.url}${path}`, { ...init, headers });
};

const transcribe = (server: VoiceRuntimeServer, body: unknown, init: RequestInit = {}) =>
  call(server, "/v1/transcribe", { method: "POST", body: JSON.stringify(body), ...init });

it("rejects a request without the launch token", async () => {
  const server = await start();
  const response = await fetch(`${server.url}/v1/health`);
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
});

it("reports health and the default model", async () => {
  const server = await start();
  const response = await call(server, "/v1/health");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    status: "ok",
    version: 1,
    busy: false,
    defaultModel: "parakeet-v3",
  });
});

it("lists models with their per-model state", async () => {
  const server = await start();
  const response = await call(server, "/v1/models");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    default: "parakeet-v3",
    models: [
      { id: "parakeet-v3", state: "ready" },
      { id: "cohere", state: "missing" },
    ],
  });
});

it("prepares a declared model", async () => {
  const prepared: string[] = [];
  const server = await start({
    provider: provider({ prepare: async (id) => void prepared.push(id) }),
  });
  const response = await call(server, "/v1/models/cohere/prepare", { method: "POST" });
  expect(response.status).toBe(202);
  expect(prepared).toEqual(["cohere"]);
  expect(await response.json()).toMatchObject({ model: { id: "cohere" } });
});

it("returns model-missing for an unknown model", async () => {
  const server = await start();
  const response = await call(server, "/v1/models/nope/prepare", { method: "POST" });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: "model-missing" } });
});

it("transcribes audio and returns text with timings", async () => {
  const seen: unknown[] = [];
  const server = await start({
    provider: provider({
      transcribe: async (input) => {
        seen.push(input);
        return {
          text: "hello world",
          model: input.model || "parakeet-v3",
          language: input.language,
        };
      },
    }),
  });
  const response = await transcribe(server, {
    audio: Buffer.from("abc").toString("base64"),
    format: "wav",
    sampleRate: 16000,
    channels: 1,
    language: "en",
    model: "parakeet-v3",
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    text: "hello world",
    model: "parakeet-v3",
    language: "en",
    timings: { queueMs: 0, transcribeMs: expect.any(Number) },
  });
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({
    format: "wav",
    sampleRate: 16000,
    channels: 1,
    language: "en",
    model: "parakeet-v3",
  });
});

it("reports busy while another transcription runs", async () => {
  const server = await start({ provider: provider({ busy: () => true }) });
  const response = await transcribe(server, { audio: Buffer.from("abc").toString("base64") });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: "busy" } });
});

it("rejects a clip over the audio size limit with too-long", async () => {
  const server = await start({ maxAudioBytes: 4 });
  const response = await transcribe(server, { audio: Buffer.alloc(16).toString("base64") });
  expect(response.status).toBe(413);
  expect(await response.json()).toMatchObject({ error: { code: "too-long" } });
});

it("maps an unknown provider failure to internal with a detail", async () => {
  const server = await start({
    provider: provider({
      transcribe: async () => {
        throw new VoiceRuntimeError("internal", "Local transcription failed", "VAD_FAILED");
      },
    }),
  });
  const response = await transcribe(server, { audio: Buffer.from("abc").toString("base64") });
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({
    error: { code: "internal", detail: "VAD_FAILED" },
  });
});

it("keeps the engine's own error code as the internal detail", async () => {
  // LocalSpeechError carries a `code` but not a `name`, so the detail must come
  // from the code (RUNTIME-INTERFACE.md §5), not the class name.
  const server = await start({
    provider: provider({
      transcribe: async () => {
        throw new LocalSpeechError("UNSUPPORTED_LANGUAGE");
      },
    }),
  });
  const response = await transcribe(server, { audio: Buffer.from("abc").toString("base64") });
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({
    error: { code: "internal", detail: "UNSUPPORTED_LANGUAGE" },
  });
});

it("publishes a private descriptor and removes it on close", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-http-"));
  const server = await createVoiceRuntimeServer({
    provider: provider(),
    directory,
    token: "test-token",
  });
  cleanups.push(async () => {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  });
  const descriptor = JSON.parse(await NodeFSP.readFile(server.descriptorPath, "utf8"));
  expect(descriptor).toMatchObject({ version: 1, url: server.url, token: "test-token" });
  expect(descriptor.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const mode = (await NodeFSP.stat(server.descriptorPath)).mode & 0o777;
  expect(mode).toBe(0o600);
  await server.close();
  await expect(NodeFSP.stat(server.descriptorPath)).rejects.toThrow();
});

it("leaves a replacement descriptor intact when the old runtime closes", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-http-"));
  cleanups.push(async () => {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  });
  const first = await createVoiceRuntimeServer({ provider: provider(), directory, token: "one" });
  const second = await createVoiceRuntimeServer({ provider: provider(), directory, token: "two" });
  await first.close();
  const descriptor = JSON.parse(await NodeFSP.readFile(second.descriptorPath, "utf8"));
  expect(descriptor).toMatchObject({ token: "two", url: second.url });
  await second.close();
  await expect(NodeFSP.stat(second.descriptorPath)).rejects.toThrow();
});
