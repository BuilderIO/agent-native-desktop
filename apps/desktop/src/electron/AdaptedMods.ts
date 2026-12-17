// @effect-diagnostics nodeBuiltinImport:off -- Fingerprinted edition files carry the exact local change for removal.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import { extractPatchFiles, sourceModKey, type SourceModPackage } from "./SourceModPackage.ts";
import type { ReviewedChange } from "./ReviewedTransaction.ts";

// Never substitute model output for a catalog payload in the trust check. A receipt
// belongs to one verified local build, and is only used for status and reversal.
export interface AdaptedMod {
  id: string;
  patch: string;
  draftPatch?: string;
}
export async function readAdapted(dir?: string): Promise<AdaptedMod[]> {
  if (!dir) return [];
  const text = await NodeFSP.readFile(NodePath.join(dir, "adapted.json"), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "[]";
      throw error;
    },
  );
  return JSON.parse(text);
}
export async function writeAdapted(dir: string, mods: readonly AdaptedMod[]) {
  if (mods.length)
    await NodeFSP.writeFile(NodePath.join(dir, "adapted.json"), JSON.stringify(mods), {
      flag: "wx",
    });
}
export async function carryAdapted(
  saved: readonly AdaptedMod[],
  repo: {
    indexed(args: string[], input?: string): Promise<string>;
    tree(): Promise<string>;
  },
  tree: string,
): Promise<AdaptedMod[]> {
  if (!saved.length) return [];
  const kept: AdaptedMod[] = [];
  for (const mod of saved) {
    try {
      await repo.indexed(["read-tree", tree]);
      await repo.indexed(["apply", "--cached", "--whitespace=nowarn", "--reverse", "-"], mod.patch);
      await repo.indexed(["apply", "--cached", "--whitespace=nowarn", "-"], mod.patch);
      if ((await repo.tree()) === tree) kept.push(mod);
    } catch {
      // Overlapping edits invalidate an adapted receipt; drop it so removal never reverts user work.
    }
  }
  return kept;
}
export function adaptedChange(
  saved: readonly AdaptedMod[],
  change: ReviewedChange,
  addition?: AdaptedMod,
) {
  const mods = saved.filter((m) => !change.patches.some((item) => item.id === m.id));
  if (addition) mods.push(addition);
  const patches = change.patches.map((item) => {
    const receipt = saved.find((m) => m.id === item.id);
    if (receipt && change.operation === "update")
      throw new Error("This custom version needs a new adaptation.");
    const local = change.operation === "install" ? addition : receipt;
    return local ? { ...item, patch: local.patch } : item;
  });
  return { mods, change: { ...change, patches } };
}

function adaptationId(target: SourceModPackage) {
  return (
    target.app +
    ":" +
    (target.app === "t3" ? sourceModKey(target) : NodeCrypto.hash("sha256", target.patch))
  );
}

export async function adaptationFor(
  target: SourceModPackage,
  patch: string,
  repo: {
    indexed(args: string[], input?: string): Promise<string>;
    tree(): Promise<string>;
    savedTree(): Promise<string>;
    patch(from: string, to: string): Promise<string>;
  },
  original: string,
  saved: string,
) {
  const allowed = extractPatchFiles(target.app, target.patch);
  const files = extractPatchFiles(target.app, patch);
  if (
    !allowed ||
    !files?.length ||
    files.some((file) => !allowed.includes(file)) ||
    /^deleted file mode /m.test(patch)
  ) {
    throw new Error("The suggestion changes files outside this mod or deletes a file. Try again.");
  }
  const id = adaptationId(target);
  const base = await repo.savedTree();
  if (original === saved && saved === base) return { id, patch };
  await repo.indexed(["read-tree", original]);
  await repo.indexed(["apply", "--cached", "--whitespace=nowarn", "-"], patch);
  const edited = await repo.tree();
  // Compare from the user's snapshot to both the saved edition and the managed
  // base. A saved customization or installed mod needs protection even with a clean draft.
  for (const path of files) {
    const removed = async (to: string) => {
      const diff = await repo.indexed([
        "--literal-pathspecs",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "-U0",
        original,
        to,
        "--",
        path,
      ]);
      return Array.from(diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gm), ([, start, count]) => ({
        start: Number(start),
        end: Number(start) + Number(count ?? 1),
      })).filter((range) => range.end > range.start);
    };
    const edits = await removed(edited);
    if (!edits.length) continue;
    for (const reference of new Set([saved, base])) {
      if (reference === original) continue;
      if (
        (await removed(reference)).some((user) =>
          edits.some((edit) => user.start < edit.end && edit.start < user.end),
        )
      )
        throw new Error(
          reference === saved
            ? "This suggestion would replace part of your draft. Try again and keep your changes."
            : "This suggestion would replace saved changes. Keep your changes and try again.",
        );
    }
  }
  if (original === saved) return { id, patch };
  // Only bring along local work in the mod's own files. Never publish an unrelated
  // draft. Reversal in the live checkout removes only what the agent contributed.
  const changed = (await repo.indexed(["diff", "--no-renames", "--name-only", "-z", saved, edited]))
    .split("\0")
    .filter((path) => allowed.includes(path));
  if (!changed.length) throw new Error("No changes to install.");
  await repo.indexed(["read-tree", saved]);
  await repo.indexed([
    "--literal-pathspecs",
    "restore",
    "--staged",
    "--source=" + edited,
    "--",
    ...changed,
  ]);
  const combined = await repo.patch(saved, await repo.tree());
  if (!combined || /^deleted file mode /m.test(combined))
    throw new Error("Your draft conflicts with this change.");
  return { id, patch: combined, draftPatch: patch };
}
