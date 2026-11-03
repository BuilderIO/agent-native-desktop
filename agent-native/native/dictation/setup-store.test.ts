import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { createVoiceSetupStore, saveVoiceSetupShortcut } from "./setup-store.ts";

it("completion survives reload and remains scoped to account and workspace", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const scope = { workspaceId: "qa", accountId: "qa-one" };
    const store = createVoiceSetupStore(root, scope);
    expect(await store.load()).toBeNull();
    await store.save({ version: 1, shortcut: "option+space" }, new AbortController().signal);
    expect(await createVoiceSetupStore(root, scope).load()).toEqual({
      version: 1,
      shortcut: "option+space",
    });
    expect(await createVoiceSetupStore(root, { ...scope, accountId: "qa-two" }).load()).toBeNull();
    expect(await createVoiceSetupStore(root, { ...scope, workspaceId: "other" }).load()).toBeNull();
    const files = await NodeFSP.readdir(root);
    expect(files).toHaveLength(1);
    expect((await NodeFSP.stat(NodePath.join(root, files[0]!))).mode & 0o777).toBe(0o600);
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});
it("invalid and cancelled completions do not write a completion file", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const store = createVoiceSetupStore(root, { workspaceId: "qa", accountId: "qa" });
    await expect(
      store.save({ version: 1, shortcut: "command+q" }, new AbortController().signal),
    ).rejects.toThrow("Invalid voice setup");
    await expect(
      store.save(
        { version: 1, shortcut: "fn", transcript: "not persisted" },
        new AbortController().signal,
      ),
    ).rejects.toThrow("Invalid voice setup");
    const aborted = new AbortController();
    aborted.abort();
    await expect(store.save({ version: 1, shortcut: "fn" }, aborted.signal)).rejects.toThrow();
    expect(await NodeFSP.readdir(root)).toEqual([]);
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});

it("a repeated setup replaces the persisted settings shortcut without losing other settings", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-shortcut-"));
  const scope = { workspaceId: "qa", accountId: "qa" };
  try {
    await saveVoiceSetupShortcut(directory, scope, "option+space", new AbortController().signal);
    const { createPreferencesStore } = await import("./preferences.ts");
    const store = createPreferencesStore(NodePath.join(directory, "voice-preferences"), scope);
    await store.save({ ...(await store.load()), language: "fr" });
    await saveVoiceSetupShortcut(directory, scope, "fn", new AbortController().signal);
    expect(await store.load()).toMatchObject({ holdShortcut: "fn", language: "fr" });
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("persists partial setup progress without enabling setup, then completion", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const scope = { workspaceId: "qa", accountId: "qa" };
    const store = createVoiceSetupStore(root, scope);
    const signal = new AbortController().signal;
    expect(await store.loadProgress()).toBeNull();
    await store.saveProgress({ version: 1, step: "microphone", shortcut: "fn" }, signal);
    expect(await createVoiceSetupStore(root, scope).loadProgress()).toEqual({
      version: 1,
      step: "microphone",
      shortcut: "fn",
    });
    expect(await store.load()).toBeNull();
    await store.saveProgress({ version: 1, step: "practice", shortcut: "option+space" }, signal);
    const resumed = createVoiceSetupStore(root, scope);
    expect(await resumed.loadProgress()).toEqual({
      version: 1,
      step: "practice",
      shortcut: "option+space",
    });
    expect(await resumed.load()).toBeNull();
    await store.save({ version: 1, shortcut: "option+space" }, signal);
    expect(await createVoiceSetupStore(root, scope).loadProgress()).toEqual({
      version: 1,
      step: "complete",
      shortcut: "option+space",
    });
    expect(await store.load()).toEqual({ version: 1, shortcut: "option+space" });
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});

it("reads legacy version 1 completion records as complete progress", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const scope = { workspaceId: "qa", accountId: "qa" };
    const name = NodeCrypto.createHash("sha256")
      .update(JSON.stringify([scope.workspaceId, scope.accountId]))
      .digest("hex");
    await NodeFSP.writeFile(
      NodePath.join(root, `${name}.json`),
      JSON.stringify({ version: 1, shortcut: "fn" }),
      "utf8",
    );
    const store = createVoiceSetupStore(root, scope);
    expect(await store.load()).toEqual({ version: 1, shortcut: "fn" });
    expect(await store.loadProgress()).toEqual({ version: 1, step: "complete", shortcut: "fn" });
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});

it("keeps a completed record authoritative when late progress arrives", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const scope = { workspaceId: "qa", accountId: "qa" };
    const store = createVoiceSetupStore(root, scope);
    const signal = new AbortController().signal;
    await store.save({ version: 1, shortcut: "control+space" }, signal);
    await store
      .saveProgress({ version: 1, step: "welcome", shortcut: "fn" }, signal)
      .catch(() => undefined);
    const resumed = createVoiceSetupStore(root, scope);
    expect(await resumed.loadProgress()).toEqual({
      version: 1,
      step: "complete",
      shortcut: "control+space",
    });
    expect(await resumed.load()).toEqual({ version: 1, shortcut: "control+space" });
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});

it("rejects complete and invalid progress without persisting transient fields", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const store = createVoiceSetupStore(root, { workspaceId: "qa", accountId: "qa" });
    const signal = new AbortController().signal;
    await expect(
      store.saveProgress({ version: 1, step: "complete", shortcut: "fn" }, signal),
    ).rejects.toThrow("Invalid voice setup");
    await expect(
      store.saveProgress({ version: 1, step: "done", shortcut: "fn" }, signal),
    ).rejects.toThrow("Invalid voice setup");
    await expect(
      store.saveProgress(
        { version: 1, step: "welcome", shortcut: "fn", transcript: "not persisted" },
        signal,
      ),
    ).rejects.toThrow("Invalid voice setup");
    await expect(
      store.saveProgress({ version: 1, step: "welcome", shortcut: "fn", tested: true }, signal),
    ).rejects.toThrow("Invalid voice setup");
    await expect(
      store.saveProgress({ version: 1, step: "welcome", shortcut: "fn", granted: true }, signal),
    ).rejects.toThrow("Invalid voice setup");
    await expect(
      store.saveProgress(
        { version: 1, step: "welcome", shortcut: "fn", proof: "recognizer-proof" },
        signal,
      ),
    ).rejects.toThrow("Invalid voice setup");
    expect(await NodeFSP.readdir(root)).toEqual([]);
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});

it("does not overwrite persisted progress when a write is cancelled", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const scope = { workspaceId: "qa", accountId: "qa" };
    const store = createVoiceSetupStore(root, scope);
    await store.saveProgress(
      { version: 1, step: "accessibility", shortcut: "fn" },
      new AbortController().signal,
    );
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      store.saveProgress(
        { version: 1, step: "practice", shortcut: "option+space" },
        aborted.signal,
      ),
    ).rejects.toThrow();
    expect(await createVoiceSetupStore(root, scope).loadProgress()).toEqual({
      version: 1,
      step: "accessibility",
      shortcut: "fn",
    });
    expect((await NodeFSP.readdir(root)).filter((entry) => entry.endsWith(".tmp"))).toEqual([]);
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});

it("isolates progress to the account and workspace scope", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const scope = { workspaceId: "qa", accountId: "qa-one" };
    await createVoiceSetupStore(root, scope).saveProgress(
      { version: 1, step: "shortcut", shortcut: "fn" },
      new AbortController().signal,
    );
    expect(
      await createVoiceSetupStore(root, { ...scope, accountId: "qa-two" }).loadProgress(),
    ).toBeNull();
    expect(
      await createVoiceSetupStore(root, { ...scope, workspaceId: "other" }).loadProgress(),
    ).toBeNull();
    expect(await createVoiceSetupStore(root, scope).load()).toBeNull();
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});

it("serializes overlapping writes from the same store instance", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const scope = { workspaceId: "qa", accountId: "qa" };
    const store = createVoiceSetupStore(root, scope);
    const signal = new AbortController().signal;
    await Promise.all([
      store.saveProgress({ version: 1, step: "welcome", shortcut: "fn" }, signal),
      store.saveProgress({ version: 1, step: "practice", shortcut: "option+space" }, signal),
    ]);
    expect(await createVoiceSetupStore(root, scope).loadProgress()).toEqual({
      version: 1,
      step: "practice",
      shortcut: "option+space",
    });
    const files = await NodeFSP.readdir(root);
    expect(files).toHaveLength(1);
    expect(files[0]!.endsWith(".tmp")).toBe(false);
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});

it("loadState returns a consistent partial and complete snapshot", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const scope = { workspaceId: "qa", accountId: "qa" };
    const store = createVoiceSetupStore(root, scope);
    const signal = new AbortController().signal;

    await store.saveProgress({ version: 1, step: "microphone", shortcut: "fn" }, signal);
    expect(await store.loadState()).toEqual({
      completion: null,
      progress: { version: 1, step: "microphone", shortcut: "fn" },
    });

    await store.save({ version: 1, shortcut: "option+space" }, signal);
    expect(await store.loadState()).toEqual({
      completion: { version: 1, shortcut: "option+space" },
      progress: { version: 1, step: "complete", shortcut: "option+space" },
    });
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});

it("loadState reads legacy version 1 records as a complete snapshot", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const scope = { workspaceId: "qa", accountId: "qa" };
    const name = NodeCrypto.createHash("sha256")
      .update(JSON.stringify([scope.workspaceId, scope.accountId]))
      .digest("hex");
    await NodeFSP.writeFile(
      NodePath.join(root, `${name}.json`),
      JSON.stringify({ version: 1, shortcut: "fn" }),
      "utf8",
    );
    const store = createVoiceSetupStore(root, scope);
    expect(await store.loadState()).toEqual({
      completion: { version: 1, shortcut: "fn" },
      progress: { version: 1, step: "complete", shortcut: "fn" },
    });
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});

it("flush waits for serialized pending writes", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-setup-test-"));
  try {
    const scope = { workspaceId: "qa", accountId: "qa" };
    const store = createVoiceSetupStore(root, scope);
    const signal = new AbortController().signal;
    const first = store.saveProgress({ version: 1, step: "welcome", shortcut: "fn" }, signal);
    const second = store.saveProgress(
      { version: 1, step: "practice", shortcut: "option+space" },
      signal,
    );
    const flushing = store.flush();
    await Promise.all([first, second, flushing]);
    expect(await store.loadProgress()).toEqual({
      version: 1,
      step: "practice",
      shortcut: "option+space",
    });
    const files = await NodeFSP.readdir(root);
    expect(files.filter((entry) => entry.endsWith(".tmp"))).toEqual([]);
  } finally {
    await NodeFSP.rm(root, { recursive: true });
  }
});
