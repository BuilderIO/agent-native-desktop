// oxlint-disable effecttsgo/node-builtin-import -- Main owns the private recording spool.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";

const MAX_BYTES = 512 * 1024 * 1024;
const MAX_METADATA_BYTES = 64 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const phases = [
  "capturing",
  "saved",
  "uncertain",
  "chunks",
  "verify",
  "completed",
  "refused",
] as const;
export type RecoveryPhase = (typeof phases)[number];
export interface RecoveryMetadata {
  id: string;
  localFile: string;
  captureIdentity: string;
  bytes: number;
  mimeType: string;
  durationMs: number;
  title: string;
  savedAt: string;
  phase: RecoveryPhase;
  discarded?: boolean;
  linkedTo?: string;
  checkpoint?: { state: string };
}
export interface RecoveryEntry {
  id: string;
  bytes: number;
  mimeType: string;
  durationMs: number;
  title: string;
  savedAt: string;
  phase: RecoveryPhase;
  recovery:
    | "resume-available"
    | "check-status"
    | "waiting-storage"
    | "needs-local-export"
    | "completed";
}
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
function validIdentity(identity: unknown): identity is string {
  if (typeof identity !== "string" || identity.length > 4096) return false;
  try {
    const v: unknown = JSON.parse(identity);
    return (
      Array.isArray(v) &&
      v.length === 3 &&
      typeof v[0] === "string" &&
      !!v[0].trim() &&
      v[0] === v[0].trim().toLowerCase() &&
      v.slice(1).every((part) => part === null || (typeof part === "string" && !!part.trim()))
    );
  } catch {
    return false;
  }
}
function parseMetadata(value: unknown, name: string): RecoveryMetadata | undefined {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !uuid.test(value.id) ||
    name !== `${value.id}.json` ||
    typeof value.localFile !== "string" ||
    !uuid.test(value.localFile.replace(/\.webm$/, "")) ||
    !value.localFile.endsWith(".webm") ||
    value.discarded === true ||
    !validIdentity(value.captureIdentity) ||
    !Number.isSafeInteger(value.bytes) ||
    (value.bytes as number) <= 0 ||
    (value.bytes as number) > MAX_BYTES ||
    typeof value.mimeType !== "string" ||
    !/^video\/(webm|mp4)(?:;[^\r\n]*)?$/.test(value.mimeType) ||
    typeof value.durationMs !== "number" ||
    !Number.isFinite(value.durationMs) ||
    value.durationMs <= 0 ||
    typeof value.title !== "string" ||
    value.title.length > 200 ||
    typeof value.savedAt !== "string" ||
    !Number.isFinite(Date.parse(value.savedAt)) ||
    typeof value.phase !== "string" ||
    !phases.includes(value.phase as RecoveryPhase) ||
    (value.linkedTo !== undefined &&
      (typeof value.linkedTo !== "string" || !uuid.test(value.linkedTo)))
  )
    return;
  return value as unknown as RecoveryMetadata;
}
async function openRegular(path: string, limit: number) {
  if (typeof NodeFSP.constants.O_NOFOLLOW !== "number")
    throw new Error("Safe local access unavailable");
  const before = await NodeFSP.lstat(path);
  if (!before.isFile() || before.size <= 0 || before.size > limit)
    throw new Error("Invalid local file");
  const handle = await NodeFSP.open(
    path,
    NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NOFOLLOW,
  );
  try {
    const after = await handle.stat();
    if (
      !after.isFile() ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      after.size !== before.size ||
      after.size <= 0 ||
      after.size > limit
    )
      throw new Error("Local file changed");
    return { handle, size: after.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** Caller owns the source handle; only a complete synced file gets the chosen name. */
export async function exportRecordingFile(
  destination: string,
  source: { handle: NodeFSP.FileHandle; size: number },
  assertCurrent: () => void,
  fs: typeof NodeFSP = NodeFSP,
) {
  if (!Number.isSafeInteger(source.size) || source.size <= 0 || source.size > MAX_BYTES)
    throw new Error("Invalid local file");
  if (typeof fs.constants.O_NOFOLLOW !== "number") throw new Error("Safe local access unavailable");
  const directory = NodePath.dirname(destination);
  const temporary = NodePath.join(directory, `.${NodeCrypto.randomUUID()}.partial`);
  let handle: NodeFSP.FileHandle | undefined;
  let owned: { dev: number; ino: number } | undefined;
  try {
    assertCurrent();
    handle = await fs.open(
      temporary,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      0o600,
    );
    owned = await handle.stat();
    assertCurrent();
    for (let position = 0; position < source.size;) {
      const bytes = Buffer.alloc(Math.min(64 * 1024, source.size - position));
      assertCurrent();
      const read = await source.handle.read(bytes, 0, bytes.length, position);
      assertCurrent();
      if (read.bytesRead <= 0) throw new Error("Local file ended unexpectedly");
      let written = 0;
      while (written < read.bytesRead) {
        assertCurrent();
        const result = await handle.write(
          bytes,
          written,
          read.bytesRead - written,
          position + written,
        );
        assertCurrent();
        if (result.bytesWritten <= 0) throw new Error("Local file write failed");
        written += result.bytesWritten;
      }
      position += read.bytesRead;
    }
    assertCurrent();
    await handle.sync();
    assertCurrent();
    await handle.close();
    handle = undefined;
    assertCurrent();
    const before = await fs.lstat(temporary);
    assertCurrent();
    if (
      !before.isFile() ||
      before.dev !== owned.dev ||
      before.ino !== owned.ino ||
      before.size !== source.size
    )
      throw new Error("Local file changed");
    // Hard-link creation is atomic and cannot replace an existing destination.
    await fs.link(temporary, destination);
    assertCurrent();
    const parent = await fs.open(directory, "r");
    try {
      assertCurrent();
      await parent.sync();
      assertCurrent();
    } finally {
      await parent.close();
    }
    assertCurrent();
  } finally {
    await handle?.close().catch(() => {});
    if (owned) {
      const remaining = await fs.lstat(temporary).catch(() => undefined);
      if (remaining?.isFile() && remaining.dev === owned.dev && remaining.ino === owned.ino)
        await fs.unlink(temporary).catch(() => {});
    }
  }
}

/** Identity must be captured at recording start and rechecked by the caller before and during export. */
export function createRecoveryStore(dir: string) {
  async function assertDirectory() {
    const stat = await NodeFSP.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Recording directory unavailable");
  }
  async function metadata(id: string, identity: string): Promise<RecoveryMetadata> {
    await assertDirectory();
    if (!uuid.test(id) || !validIdentity(identity)) throw new Error("Recording unavailable");
    const name = `${id}.json`;
    const file = await openRegular(NodePath.join(dir, name), MAX_METADATA_BYTES);
    try {
      const parsed = parseMetadata(JSON.parse(await file.handle.readFile("utf8")), name);
      if (!parsed || parsed.captureIdentity !== identity) throw new Error("Recording unavailable");
      return parsed;
    } finally {
      await file.handle.close();
    }
  }
  async function open(id: string, identity: string) {
    const row = await metadata(id, identity);
    const file = await openRegular(NodePath.join(dir, row.localFile), MAX_BYTES);
    if (row.phase === "capturing" ? file.size < row.bytes : file.size !== row.bytes) {
      await file.handle.close();
      throw new Error("Recording unavailable");
    }
    return { metadata: row, handle: file.handle, size: row.bytes };
  }
  return {
    async list(identity: string): Promise<RecoveryEntry[]> {
      if (!validIdentity(identity)) return [];
      await assertDirectory();
      const names = await NodeFSP.readdir(dir);
      const result: RecoveryEntry[] = [];
      for (const name of names) {
        if (!name.endsWith(".json") || !uuid.test(name.slice(0, -5))) continue;
        try {
          const file = await open(name.slice(0, -5), identity);
          await file.handle.close();
          if (file.metadata.linkedTo) continue;
          const { id, bytes, mimeType, durationMs, title, savedAt, phase } = file.metadata;
          result.push({
            id,
            bytes,
            mimeType,
            durationMs,
            title,
            savedAt,
            phase,
            recovery:
              phase === "completed"
                ? "completed"
                : phase === "chunks" && file.metadata.checkpoint?.state === "boundary"
                  ? "resume-available"
                  : file.metadata.checkpoint?.state === "waiting-storage"
                    ? "waiting-storage"
                    : ["in-flight", "verifying"].includes(file.metadata.checkpoint?.state ?? "")
                      ? "check-status"
                      : "needs-local-export",
          });
        } catch {
          /* Ignore unrelated, unbound, malformed, missing, or unsafe spool files. */
        }
      }
      return result.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    },
    /**
     * Source native_fullscreen_recording_clear_upload + the orphan sweep: once a recording finished uploading, the
     * local backup is dead weight - it fills the disk and keeps a clip nobody needs in the "needs attention" list.
     * Video first, then the metadata pointing at it, so a crash between the two leaves an orphan the list already
     * ignores rather than a live pointer to a missing file. Anything unreadable or not ours is left alone.
     */
    async pruneCompleted(identity: string, keepId?: string): Promise<number> {
      if (!validIdentity(identity)) return 0;
      await assertDirectory();
      let names: string[];
      try {
        names = await NodeFSP.readdir(dir);
      } catch {
        return 0;
      }
      let removed = 0;
      for (const name of names) {
        if (!name.endsWith(".json") || !uuid.test(name.slice(0, -5))) continue;
        const id = name.slice(0, -5);
        if (keepId !== undefined && id === keepId) continue;
        try {
          const row = await metadata(id, identity);
          if (row.phase !== "completed") continue;
          await NodeFSP.unlink(NodePath.join(dir, row.localFile)).catch(() => {});
          await NodeFSP.unlink(NodePath.join(dir, `${id}.json`)).catch(() => {});
          removed += 1;
        } catch {
          /* Not ours, malformed or unreadable: leave it exactly as it is. */
        }
      }
      return removed;
    },
    /** Caller owns and must close this read-only handle; never expose it to a renderer. */
    openExport: open,
  };
}
