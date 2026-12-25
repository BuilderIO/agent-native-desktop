// oxlint-disable effecttsgo/node-builtin-import -- Staged downloads write to and replace local filesystem paths in Electron main.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export const STAGED_SAVE_WRITE_ERROR =
  "Check that you can write to this folder or choose another location.";

const STAGED_FILE_NAME =
  /^\.(?:export|save)-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const STAGED_RETENTION_MS = 86_400_000;

/** Removes abandoned staged files older than 24 h while skipping any active paths. */
export async function cleanOldStagedFiles(
  root: string,
  now: number,
  active?: ReadonlySet<string>,
): Promise<void> {
  const entries = await NodeFSP.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !STAGED_FILE_NAME.test(entry.name)) continue;
    const filePath = NodePath.join(root, entry.name);
    if (active?.has(filePath)) continue;
    const info = await NodeFSP.lstat(filePath).catch(() => undefined);
    if (info?.isFile() && now - info.mtimeMs > STAGED_RETENTION_MS) {
      await NodeFSP.unlink(filePath).catch(() => {});
    }
  }
}

async function copyNewFile(stage: string, target: string) {
  let created: NodeFS.BigIntStats | undefined;
  try {
    await using file = await NodeFSP.open(target, "wx", 0o600);
    created = await file.stat({ bigint: true });
    await NodeFSP.writeFile(file, NodeFS.createReadStream(stage));
    await file.sync();
  } catch (error) {
    // A failed exclusive open or a replacement during the copy leaves someone else's file.
    if (created) {
      const current = await NodeFSP.lstat(target, { bigint: true }).catch(() => undefined);
      if (current?.dev === created.dev && current.ino === created.ino) {
        await NodeFSP.unlink(target).catch(() => {});
      }
    }
    throw error;
  }
}

/** Atomically replaces or creates target from a staged file; returns a user message on invalid target. */
export async function publishStagedFile(
  stage: string,
  target: string,
): Promise<string | undefined> {
  const existing = await NodeFSP.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (existing) {
    if (!existing.isFile()) return "Choose a regular file instead of a folder or a link.";
    await NodeFSP.access(target, NodeFSP.constants.W_OK);
    await NodeFSP.chmod(stage, existing.mode & 0o777);
  }
  try {
    await NodeFSP.rename(stage, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A save panel can authorize creation of the chosen file without granting folder access.
    if (!existing && (code === "EXDEV" || code === "EPERM" || code === "EACCES")) {
      await copyNewFile(stage, target);
      return undefined;
    }
    if (code !== "EXDEV") throw error;
    const copy = NodePath.join(NodePath.dirname(target), NodePath.basename(stage));
    await NodeFSP.copyFile(stage, copy, NodeFSP.constants.COPYFILE_EXCL);
    try {
      await NodeFSP.rename(copy, target);
    } finally {
      await NodeFSP.unlink(copy).catch(() => {});
    }
  }
  return undefined;
}
