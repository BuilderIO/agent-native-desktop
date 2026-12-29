// oxlint-disable effecttsgo/node-builtin-import -- Owns the runtime folders of the launcher's local web apps.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { removeBundleTree, removeLeftoverTrees, uninstallBundle } from "./NativeBundle.ts";

// A runtime can be a whole Mac app with an app.asar, which Electron's own fs cannot delete. Every
// delete here goes through NativeBundle.

// Stages this process is still filling. Any other `.setup-*` was left by an earlier failure.
const filling = new Set<string>();

export async function clearLocalWebLeftovers(base: string) {
  await removeLeftoverTrees(base, (name) => name.startsWith("runtime.removing-"));
  await removeLeftoverTrees(
    NodePath.join(base, "runtime"),
    (name, path) =>
      name.includes(".removing-") || (name.startsWith(".setup-") && !filling.has(path)),
  );
}

/** Runs `fill` with a new stage folder, which is gone afterwards unless `fill` moved it away. */
export async function withSetupStage<T>(runtime: string, fill: (stage: string) => Promise<T>) {
  const stage = NodePath.join(runtime, ".setup-" + NodeCrypto.randomUUID());
  filling.add(stage);
  try {
    await NodeFSP.mkdir(stage, { mode: 0o700 });
    return await fill(stage);
  } finally {
    await removeBundleTree(stage).catch(() => {});
    filling.delete(stage);
  }
}

export async function replaceRuntime(stage: string, folder: string) {
  await uninstallBundle(folder);
  await NodeFSP.rename(stage, folder);
}

// The runtime leaves its place before it is deleted, so a delete that fails part way leaves an app
// that Open sets up again and Uninstall can finish.
export async function removeLocalWebRuntime(base: string) {
  await clearLocalWebLeftovers(base);
  await uninstallBundle(NodePath.join(base, "runtime"));
}
