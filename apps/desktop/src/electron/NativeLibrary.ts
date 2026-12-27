// oxlint-disable effecttsgo/node-builtin-import -- Electron checks the signed guest's account directories.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export function stableGuestVersion(version: string | null) {
  return version && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(version)
    ? version
    : null;
}

export async function libraryEntry(path: string) {
  return NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

// Deleting the data or restoring a backup must not invalidate the claim.
// A claim belongs to this Desktop installation, never to a particular inode.
export async function accountLibrary(home: string, name: string, claimed: boolean) {
  const support = NodePath.join(home, "Library", "Application Support");
  const data = NodePath.join(support, name);
  for (const path of [NodePath.dirname(support), support, data]) {
    const info = await libraryEntry(path);
    if (!info) return true;
    if (!info.isDirectory()) return false;
  }
  return claimed || (await NodeFSP.readdir(data)).every((name) => name === ".DS_Store");
}

export async function readLibraryClaim(path: string) {
  const file = await libraryEntry(path);
  if (!file) return null;
  if (!file.isFile() || file.nlink !== 1 || file.size > 100)
    throw new Error("Invalid library record.");
  const value = await NodeFSP.readFile(path, "utf8");
  if (value === "") return null;
  const version = stableGuestVersion(value);
  if (!version) throw new Error("Invalid library version.");
  return version;
}
