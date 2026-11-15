import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createLocalVoiceEngine, wrapPcmAudio } from "./local.ts";

const dirs: string[] = [];
const engines: ReturnType<typeof createLocalVoiceEngine>[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(engines.splice(0).map((engine) => engine.dispose()));
  await Promise.all(dirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })));
});
async function fixture(behavior = "normal") {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-engine-"));
  dirs.push(dir);
  const helperPath = NodePath.join(dir, "helper");
  await NodeFSP.writeFile(
    helperPath,
    `#!${process.execPath}
const readline = require('node:readline');
const behavior = ${JSON.stringify(behavior)};
if (behavior !== 'startup') console.log(JSON.stringify({event:'ready'}));
readline.createInterface({input:process.stdin}).on('line', line => {
  const request = JSON.parse(line);
  if (behavior === 'invalid') console.log('invalid');
  else if (behavior !== 'hang') console.log(JSON.stringify({id:request.id,text:'result'}));
});
`,
    { mode: 0o700 },
  );
  return helperPath;
}
function engine(
  helperPath: string,
  options: { modelPath?: (signal: AbortSignal) => Promise<string>; idleMs?: number } = {},
) {
  const result = createLocalVoiceEngine({
    helperPath,
    modelPath: options.modelPath ?? (async () => "model"),
    idleMs: options.idleMs,
  });
  engines.push(result);
  return result;
}
const signal = () => new AbortController().signal;

it("warms once and reuses the helper for requests", async () => {
  const modelPath = vi.fn(async () => "model");
  const instance = engine(await fixture(), { modelPath });
  await instance.warm(signal());
  expect(await instance.transcribe("one", signal())).toBe("result");
  expect(await instance.transcribe("two", signal())).toBe("result");
  expect(modelPath).toHaveBeenCalledOnce();
});

it("unloads after idle and loads again for the next request", async () => {
  const modelPath = vi.fn(async () => "model");
  const instance = engine(await fixture(), { modelPath, idleMs: 100 });
  vi.useFakeTimers();
  await instance.warm(signal());
  await vi.advanceTimersByTimeAsync(100);
  vi.useRealTimers();
  expect(await instance.transcribe("one", signal())).toBe("result");
  expect(modelPath).toHaveBeenCalledTimes(2);
});

it("rejects malformed helper responses and missing helpers", async () => {
  const bad = engine(await fixture("invalid"));
  await expect(bad.transcribe("one", signal())).rejects.toThrow();
  const missing = engine("/nonexistent/voice-helper");
  await expect(missing.warm(signal())).rejects.toThrow();
});

it("cancels an in-flight request", async () => {
  const instance = engine(await fixture("hang"));
  await instance.warm(signal());
  const controller = new AbortController();
  const result = instance.transcribe("one", controller.signal);
  await Promise.resolve();
  controller.abort();
  await expect(result).rejects.toThrow();
});

it("cancels warm while the child is starting", async () => {
  const instance = engine(await fixture("startup"));
  const controller = new AbortController();
  const result = instance.warm(controller.signal);
  await Promise.resolve();
  controller.abort();
  let outcome = "stuck";
  void result.then(
    () => {
      outcome = "resolved";
    },
    () => {
      outcome = "rejected";
    },
  );
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(outcome).toBe("rejected");
});

it("cancels a request even if model resolution ignores its signal", async () => {
  const instance = engine(await fixture(), { modelPath: () => new Promise(() => {}) });
  const controller = new AbortController();
  const result = instance.transcribe("one", controller.signal);
  controller.abort();
  let outcome = "stuck";
  void result.then(
    () => {
      outcome = "resolved";
    },
    () => {
      outcome = "rejected";
    },
  );
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(outcome).toBe("rejected");
});

it("wraps raw pcm in a float32 wav container", () => {
  const wav = wrapPcmAudio(Buffer.alloc(4), 16_000, 1);
  expect(wav.length).toBe(48);
  expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
  expect(wav.readUInt16LE(20)).toBe(3);
  expect(wav.readUInt16LE(22)).toBe(1);
  expect(wav.readUInt32LE(24)).toBe(16_000);
  expect(wav.readUInt32LE(40)).toBe(4);
});

it("transcribes raw pcm bytes by writing a temporary wav", async () => {
  const instance = engine(await fixture());
  expect(instance.busy()).toBe(false);
  await expect(
    instance.transcribeBytes(
      { audio: Buffer.alloc(8), format: "pcm", sampleRate: 16_000, channels: 1, language: "en" },
      signal(),
    ),
  ).resolves.toBe("result");
  expect(instance.busy()).toBe(false);
});

it("rejects raw pcm without a sample rate", async () => {
  const instance = engine(await fixture());
  await expect(
    instance.transcribeBytes(
      { audio: Buffer.alloc(4), format: "pcm", channels: 1, language: "en" },
      signal(),
    ),
  ).rejects.toThrow();
});

it("rejects pending warm when disposed during model resolution", async () => {
  const instance = engine(await fixture(), { modelPath: () => new Promise(() => {}) });
  const result = instance.warm(signal());
  await instance.dispose();
  let outcome = "stuck";
  void result.then(
    () => {
      outcome = "resolved";
    },
    () => {
      outcome = "rejected";
    },
  );
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(outcome).toBe("rejected");
});
