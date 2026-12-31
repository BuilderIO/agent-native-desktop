// oxlint-disable effecttsgo/node-builtin-import -- Measures and removes real files on disk.
import type * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { disk } from "./EditionFs.ts";

/** Downloaded tools, their caches and build scratch folders, which live beside the built apps. */
const TOOL_ENTRY =
  /^(tool-.+|cargo-home|rustup-home|electron-cache|electron-builder-cache|fonts|craft-i18n|home|tmp)$/;

async function entries(dir: string): Promise<string[]> {
  try {
    return await disk.readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The tools under `root` that only this app uses: none while any other app has files there. */
export async function ownToolDirs(root: string, appDir: string): Promise<string[]> {
  const others = (await entries(root)).filter((name) => NodePath.join(root, name) !== appDir);
  if (others.some((name) => !TOOL_ENTRY.test(name) && !name.startsWith("."))) return [];
  return others.filter((name) => TOOL_ENTRY.test(name)).map((name) => NodePath.join(root, name));
}

/** Bytes on disk under `path`. Links are counted themselves and never followed. */
export async function sizeOf(path: string): Promise<number> {
  let stat: Awaited<ReturnType<typeof NodeFSP.lstat>>;
  try {
    stat = await disk.lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  if (!stat.isDirectory()) return Number(stat.size);
  let total = 0;
  for (const name of await entries(path)) total += await sizeOf(NodePath.join(path, name));
  return total;
}

export async function removeAll(paths: readonly string[]) {
  for (const path of paths) await disk.rm(path, { recursive: true, force: true });
}
