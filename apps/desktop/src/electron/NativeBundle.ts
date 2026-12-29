// oxlint-disable effecttsgo/node-builtin-import -- Filesystem operations on Desktop-owned app bundles.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// Electron's patched fs descends into app.asar and can leave a half-deleted
// bundle. Like Mailspring, use the real filesystem only for owned trees.
const disk = ((process.getBuiltinModule("node:original-fs") as typeof NodeFS | undefined) ?? NodeFS)
  .promises;

export async function removeBundleTree(path: string) {
  await disk.rm(path, { recursive: true, force: true });
}

export async function uninstallBundle(path: string) {
  // A same-directory rename keeps the live bundle whole until it disappears.
  const retired = path + ".removing-" + NodeCrypto.randomUUID();
  try {
    await disk.rename(path, retired);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await removeBundleTree(retired);
}

/** Deletes the trees an earlier failure left in an owned folder. Never fails its caller. */
export async function removeLeftoverTrees(
  parent: string,
  isLeftover: (name: string, path: string) => boolean,
) {
  const names = await disk.readdir(parent).catch(() => [] as string[]);
  for (const name of names) {
    const path = NodePath.join(parent, name);
    if (isLeftover(name, path)) await removeBundleTree(path).catch(() => {});
  }
}
