// oxlint-disable effecttsgo/node-builtin-import -- The launcher owns these private preference and edition files.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { readAdapted, type AdaptedMod } from "./AdaptedMods.ts";

export function createProductionBuilds(root: string) {
  const running = new Map<string, Promise<void>>();
  const marker = (id: string) => NodePath.join(root, "paused-builds", encodeURIComponent(id));
  async function paused(id: string) {
    return NodeFSP.lstat(marker(id)).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return false;
      },
    );
  }
  return {
    paused,
    async setPaused(id: string, value: boolean) {
      const path = marker(id);
      if (value) {
        await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });
        await NodeFSP.writeFile(path, "", { mode: 0o600 });
      } else await NodeFSP.rm(path, { force: true });
    },
    async status(id: string) {
      return { paused: await paused(id), building: running.has(id) };
    },
    rebuild(id: string, run: () => Promise<void>) {
      const existing = running.get(id);
      if (existing) return existing;
      const task = run().finally(() => running.delete(id));
      running.set(id, task);
      return task;
    },
  };
}

// Recompilation is not a new edit. Preserve the last change, adaptation records,
// prior checkout, rollback target and Undo rather than calling Keep again.
export async function rebuildSaved<T extends { sourceDigest?: string }>(
  saved: T,
  dir: (edition: T) => string,
  ops: {
    clean: () => Promise<string>;
    build: (tree: string, latest: string | undefined, mods: readonly AdaptedMod[]) => Promise<T>;
    verify: (candidate: T) => Promise<void>;
    publish: (candidate: T) => Promise<void>;
  },
) {
  const before = await ops.clean();
  const latest = await NodeFSP.readFile(NodePath.join(dir(saved), "latest.patch"), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    },
  );
  const candidate = await ops.build(before, latest, await readAdapted(dir(saved)));
  try {
    await ops.verify(candidate);
    if (
      (saved.sourceDigest && saved.sourceDigest !== candidate.sourceDigest) ||
      before !== (await ops.clean())
    )
      throw new Error("Source changed during the rebuild. Review the changes first.");
    await ops.publish(candidate);
    return candidate;
  } catch (error) {
    await NodeFSP.rm(dir(candidate), { recursive: true, force: true });
    throw error;
  }
}
