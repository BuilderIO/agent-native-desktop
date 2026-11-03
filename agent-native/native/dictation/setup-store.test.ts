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
