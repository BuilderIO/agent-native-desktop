import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createVoiceRuntime } from "./runtime.ts";
import { defaultPreferences } from "./preferences.ts";

const dirs: string[] = [];
const runtimes: Awaited<ReturnType<typeof createVoiceRuntime>>[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  await Promise.all(dirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })));
});
async function fixture() {
  const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-runtime-"));
  dirs.push(stateDir);
  const onModelProgress = vi.fn();
  const runtime = await createVoiceRuntime({
    stateDir,
    scope: { workspaceId: "workspace", accountId: "account" },
    shortcutHelper: "/missing/shortcut",
    captureHelper: "/missing/capture",
    localHelper: "/missing/local",
    session: () => ({
      fetch: async () => {
        throw new Error("unexpected session access");
      },
    }),
    origin: "https://example.test",
    onState: vi.fn(),
    onModelProgress,
  });
  runtimes.push(runtime);
  return { runtime, stateDir, onModelProgress };
}

it("initializes without starting capture or downloading models", async () => {
  const { runtime, stateDir, onModelProgress } = await fixture();
  expect(runtime.preferences()).toEqual(defaultPreferences());
  expect(await NodeFSP.readdir(stateDir)).toEqual([]);
  expect(onModelProgress).not.toHaveBeenCalled();
});

it("serializes concurrent updates using call-time snapshots", async () => {
  const { runtime } = await fixture();
  const first = { ...defaultPreferences(), dictionary: [{ spoken: "one", replacement: "One" }] };
  const second = {
    ...defaultPreferences(),
    language: "fr",
    dictionary: [{ spoken: "two", replacement: "Two" }],
  };
  const pendingFirst = runtime.updatePreferences(first);
  const pendingSecond = runtime.updatePreferences(second);
  first.dictionary[0]!.replacement = "mutated";
  second.dictionary[0]!.replacement = "mutated";
  await Promise.all([pendingFirst, pendingSecond]);
  expect(runtime.preferences().language).toBe("fr");
  expect(runtime.preferences().dictionary).toEqual([{ spoken: "two", replacement: "Two" }]);
  const copy = runtime.preferences();
  copy.dictionary[0]!.replacement = "changed";
  expect(runtime.preferences().dictionary[0]!.replacement).toBe("Two");
});

it("recovers after invalid save and keeps preferences scoped", async () => {
  const { runtime, stateDir } = await fixture();
  const invalid = runtime.updatePreferences({ ...defaultPreferences(), modelId: "invalid" });
  const valid = runtime.updatePreferences({ ...defaultPreferences(), language: "fr" });
  await expect(invalid).rejects.toThrow();
  await valid;
  expect(runtime.preferences().language).toBe("fr");
  const files = await NodeFSP.readdir(NodePath.join(stateDir, "voice-preferences"));
  expect(files).toHaveLength(1);
});

it("rejects queued updates when disposed before they start", async () => {
  const { runtime } = await fixture();
  const pending = runtime.updatePreferences({ ...defaultPreferences(), language: "fr" });
  const result = pending.catch((error: unknown) => error);
  await runtime.dispose();
  expect(await result).toBeInstanceOf(Error);
  await expect(runtime.updatePreferences(defaultPreferences())).rejects.toThrow();
  expect(runtime.preferences()).toEqual(defaultPreferences());
});
