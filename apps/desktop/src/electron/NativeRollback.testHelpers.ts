// oxlint-disable effecttsgo/node-builtin-import -- Exercise native edition recovery on disk.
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

export async function checkNativeDiscard(
  source: {
    diff(): Promise<string>;
    preview(patch: string): Promise<{ readonly editionId: string }>;
    discard(reviewedPatch?: string): Promise<void>;
    status(): Promise<{ changed: boolean; previewReady: boolean }>;
    previewEdition(): Promise<{ appPath: string } | null>;
  },
  trackedFile: string,
  untrackedFile: string,
  draftContent: string,
  untrackedContent: string,
) {
  const original = await NodeFSP.readFile(trackedFile, "utf8");
  await NodeFSP.writeFile(trackedFile, draftContent);
  const patch = await source.diff();
  await source.preview(patch);
  // Adding an unseen file after review must block a reviewed discard without losing work.
  await NodeFSP.writeFile(untrackedFile, untrackedContent);
  await expect(source.discard(patch)).rejects.toThrow(/moved after review/);
  expect(await NodeFSP.readFile(trackedFile, "utf8")).toBe(draftContent);
  expect(await NodeFSP.readFile(untrackedFile, "utf8")).toBe(untrackedContent);
  expect(await source.previewEdition()).not.toBeNull();

  // Re-reviewing with the latest patch succeeds and removes both tracked and untracked drafts.
  const latestPatch = await source.diff();
  await source.discard(latestPatch);
  expect(await NodeFSP.readFile(trackedFile, "utf8")).toBe(original);
  await expect(NodeFSP.stat(untrackedFile)).rejects.toThrow();
  expect(await source.status()).toMatchObject({ changed: false, previewReady: false });
  expect(await source.previewEdition()).toBeNull();
}
