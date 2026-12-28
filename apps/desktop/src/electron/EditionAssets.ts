// oxlint-disable effecttsgo/node-builtin-import -- Both source managers verify the same immutable edition format.
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

/** True for a relative link that stays inside the Mac app bundle holding it. */
async function staysInBundle(root: string, link: string) {
  const parts = NodePath.relative(root, link).split(NodePath.sep);
  const depth = parts.findIndex((part) => part.endsWith(".app"));
  if (depth < 0 || NodePath.isAbsolute(await NodeFSP.readlink(link))) return false;
  const bundle = await NodeFSP.realpath(NodePath.join(root, ...parts.slice(0, depth + 1)));
  const target = await NodeFSP.realpath(link).catch(() => "");
  return target.startsWith(bundle + NodePath.sep);
}

export async function fingerprint(
  path: string,
  manifest?: Map<string, string>,
  assets?: Map<string, Buffer>,
) {
  const hash = NodeCrypto.createHash("sha256");
  async function visit(dir: string) {
    const files = await NodeFSP.readdir(dir, { withFileTypes: true });
    for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = NodePath.join(dir, file.name);
      if (file.isDirectory()) await visit(name);
      else if (file.isFile()) {
        const relative = NodePath.relative(path, name);
        const bytes = await NodeFSP.readFile(name);
        if (assets && relative.startsWith("dist/")) assets.set(relative.slice(5), bytes);
        const digest = NodeCrypto.hash("sha256", bytes);
        manifest?.set(relative, digest);
        hash.update(relative).update("\0").update(digest);
      } else if (file.isSymbolicLink() && (await staysInBundle(path, name))) {
        // Mac frameworks link to their own current version.
        const relative = NodePath.relative(path, name);
        const digest = NodeCrypto.hash("sha256", "link:" + (await NodeFSP.readlink(name)));
        manifest?.set(relative, digest);
        hash.update(relative).update("\0").update(digest);
      } else {
        throw new Error("A preview cannot contain links or special files.");
      }
    }
  }
  if (!(await NodeFSP.lstat(path)).isDirectory()) throw new Error("Invalid edition directory.");
  await visit(path);
  return hash.digest("hex");
}

// Capture only verified output. The launcher can prune old directories while a phone still needs lazy chunks.
export async function savedAssets(dir: string, digest: string) {
  const files = new Map<string, Buffer>();
  if ((await fingerprint(dir, undefined, files)) !== digest || !files.has("index.html"))
    throw new Error("Saved app changed");
  return files;
}
