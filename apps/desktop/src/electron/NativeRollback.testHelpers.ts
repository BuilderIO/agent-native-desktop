// @effect-diagnostics nodeBuiltinImport:off -- Exercise native edition recovery on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { expect } from "vite-plus/test";

export async function checkNativeRollback(
  source: {
    status(): Promise<{ canRollback: boolean; commit: string }>;
    edition(): Promise<{ appPath: string } | null>;
    rollback(): Promise<void>;
  },
  base: string,
  file: string,
  executable: string,
) {
  const ledger = NodePath.join(base, "editions.json");
  const original = await NodeFSP.readFile(ledger, "utf8");
  const state = JSON.parse(original) as { previous: string; commits: Record<string, string> };
  const originalCommit = state.commits[state.previous];
  const active = await source.edition();
  const commit = (await source.status()).commit;
  const contents = await NodeFSP.readFile(file);
  const previous = NodePath.join(
    base,
    "editions",
    state.previous,
    NodePath.basename(active!.appPath),
  );
  const binary = NodePath.join(previous, "Contents", "MacOS", executable);
  const backup = NodePath.join(base, "backup");

  async function expectUnchanged() {
    expect(await source.edition()).toEqual(active);
    expect((await source.status()).commit).toBe(commit);
    expect(await NodeFSP.readFile(file)).toEqual(contents);
  }

  async function expectUnavailable() {
    await expect(source.rollback()).rejects.toThrow(/missing or damaged/);
    expect((await source.status()).canRollback).toBe(false);
    expect(await NodeFSP.readFile(ledger, "utf8")).toBe(original);
    await expectUnchanged();
  }

  await NodeFSP.rename(previous, backup);
  await expectUnavailable();
  await NodeFSP.rename(backup, previous);
  await NodeFSP.rename(binary, backup);
  await NodeFSP.writeFile(binary, "", { mode: 0o755 });
  await expectUnavailable();
  await NodeFSP.writeFile(binary, "not executable");
  await NodeFSP.chmod(binary, 0o644);
  await expectUnavailable();
  await NodeFSP.rm(binary);
  await NodeFSP.symlink(backup, binary);
  await expectUnavailable();
  await NodeFSP.rename(backup, binary);

  state.commits[state.previous] = "deadbeef".repeat(5);
  await NodeFSP.writeFile(ledger, JSON.stringify(state));
  await expect(source.rollback()).rejects.toThrow();
  await expectUnchanged();

  await NodeFSP.writeFile(ledger, original);
  expect((await source.status()).canRollback).toBe(true);
  await source.rollback();
  expect((await source.edition())?.appPath).toBe(previous);
  expect((await source.status()).commit).toBe(originalCommit);
}
