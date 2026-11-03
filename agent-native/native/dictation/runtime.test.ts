import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createVoiceRuntime } from "./runtime.ts";
import * as VoiceFlow from "./flow.ts";
import * as LocalSpeech from "./local.ts";
import { createVoiceHistoryStore } from "./history.ts";
import { defaultPreferences } from "./preferences.ts";

const dirs: string[] = [];
const runtimes: Awaited<ReturnType<typeof createVoiceRuntime>>[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  await Promise.all(dirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })));
});
async function fixture(authorized = false) {
  const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-runtime-"));
  dirs.push(stateDir);
  const onModelProgress = vi.fn();
  let account = "account";
  const session = {
    fetch: async () => {
      if (!authorized) throw new Error("unexpected session access");
      return Response.json({ email: "qa@example.test", userId: account, orgId: "workspace" });
    },
  };
  const runtime = await createVoiceRuntime({
    stateDir,
    scope: { workspaceId: "workspace", accountId: "account" },
    shortcutHelper: "/missing/shortcut",
    captureHelper: "/missing/capture",
    localHelper: "/missing/local",
    session: () => session,
    origin: "https://example.test",
    onState: vi.fn(),
    onModelProgress,
  });
  runtimes.push(runtime);
  return {
    runtime,
    stateDir,
    onModelProgress,
    setAccount: (value: string) => {
      account = value;
    },
  };
}

it("initializes without starting capture or downloading models", async () => {
  const { runtime, stateDir, onModelProgress } = await fixture();
  expect(runtime.preferences()).toEqual({ ...defaultPreferences(), holdShortcut: "fn" });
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
  expect(runtime.preferences()).toEqual({ ...defaultPreferences(), holdShortcut: "fn" });
});

it("lists and copies only current account history and rejects after account change or disposal", async () => {
  const f = await fixture(true);
  const store = createVoiceHistoryStore(NodePath.join(f.stateDir, "voice-history"), {
    workspaceId: "workspace",
    accountId: "account",
  });
  await store.append("QA cleaned sentence", new AbortController().signal);
  const rows = await f.runtime.history();
  expect(rows).toHaveLength(1);
  const writeText = vi.fn();
  await f.runtime.copyHistory(rows[0]!.id, writeText);
  expect(writeText).toHaveBeenCalledWith("QA cleaned sentence");
  f.setAccount("foreign");
  await expect(f.runtime.history()).rejects.toThrow("Voice account changed");
  await expect(f.runtime.copyHistory(rows[0]!.id, writeText)).rejects.toThrow(
    "Voice account changed",
  );
  expect(writeText).toHaveBeenCalledOnce();
  await f.runtime.dispose();
  await expect(f.runtime.history()).rejects.toThrow("unavailable");
});

it("uses the saved model even when native preference refresh fails, and permits retry", async () => {
  const realFlow = VoiceFlow.createVoiceFlow;
  const refresh = vi
    .fn()
    .mockRejectedValueOnce(new Error("Microphone unavailable"))
    .mockResolvedValue(undefined);
  const flowSpy = vi
    .spyOn(VoiceFlow, "createVoiceFlow")
    .mockImplementationOnce((options) => ({ ...realFlow(options), refreshPreferences: refresh }));
  const warmed: string[] = [];
  let created = 0;
  const engineSpy = vi.spyOn(LocalSpeech, "createLocalVoiceEngine").mockImplementation(() => {
    const model = created++ === 0 ? "cohere" : "unified-en";
    return {
      warm: async () => {
        warmed.push(model);
      },
      transcribe: async () => "QA test",
      dispose: async () => {},
    };
  });
  try {
    const { runtime } = await fixture();
    const input = { ...defaultPreferences(), modelId: "unified-en" };
    await expect(runtime.updatePreferences(input)).rejects.toThrow("Microphone unavailable");
    expect(runtime.preferences().modelId).toBe("unified-en");
    await runtime.warm(new AbortController().signal);
    expect(warmed.at(-1)).toBe(runtime.preferences().modelId);
    await runtime.updatePreferences(input);
    await runtime.warm(new AbortController().signal);
    expect(warmed.at(-1)).toBe("unified-en");
  } finally {
    flowSpy.mockRestore();
    engineSpy.mockRestore();
  }
});
