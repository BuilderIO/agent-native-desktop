import * as Schema from "effect/Schema";
import * as Clock from "effect/Clock";
// oxlint-disable effecttsgo/node-builtin-import -- SQLite's exclusive lock and the filesystem snapshot must share one lifetime.
import * as NodeChildProcess from "node:child_process";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import { DATABASE_MIGRATIONS_STARTED_MESSAGE } from "@t3tools/shared/databaseMigrationLog";

import { backupCanClone, syncDirectory, syncFile } from "../serviceLauncher.ts";
import { recordedMigrations } from "./databaseMigrationHead.ts";
import { BUILD_MIGRATION_HEAD, checkMigrationHistory } from "./Migrations.ts";

const week = 7 * 24 * 60 * 60 * 1000;
const spaceError =
  "Not enough disk space to save a copy of your chats before updating. Free up space and reopen Agent-Native. Your chats have not been upgraded.";

// Read the schema and the complete migration ledger, including committed WAL pages.
// This deliberately doesn't scan message bodies or walk every index.
const queries = [
  "PRAGMA page_count",
  "PRAGMA schema_version",
  "SELECT name FROM sqlite_schema WHERE name='effect_sql_migrations'",
  "SELECT * FROM effect_sql_migrations ORDER BY migration_id",
];

// A writable SQLite handle checkpoints the source WAL on close even on failure.
// Hold the lock in a process that never writes and exits without closing SQLite.
// Loss of the parent also closes the IPC channel and releases the OS locks.
const lockScript = `
 const db = new (require("node:sqlite").DatabaseSync)(process.argv[1], {timeout: 2000});
 process.on("disconnect", () => process.exit(0));
 const mode = db.prepare("PRAGMA journal_mode").get().journal_mode;
 // A Windows exclusive rollback lock prevents copying files spanning the lock byte.
 if (process.platform === "win32" && mode !== "wal") db.exec("BEGIN IMMEDIATE");
 else db.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE");
 const result = [];
 for (const query of ${JSON.stringify(queries)}) {
   const rows = db.prepare(query).all();
   result.push(rows);
   if (!rows.length) break;
 }
 process.send(JSON.stringify(result));
`;

async function lockedCopy(file: string, dest: string, signal: AbortSignal, reserve: number) {
  const child = NodeChildProcess.spawn(process.execPath, ["-e", lockScript, file], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    signal,
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  const closed = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    const expected = await new Promise<string>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => reject(new Error("Could not lock the database.")));
      child.once("message", (message) =>
        typeof message === "string" ? resolve(message) : reject(new Error("Invalid snapshot.")),
      );
    });
    const source = await NodeFS.promises.stat(file, { bigint: true });
    const walBytes = await bytes(file + "-wal");
    await copyBackupFile(file, dest, signal, reserve);
    if (walBytes) await copyBackupFile(file + "-wal", dest + "-wal", signal, reserve);
    const result = {
      identity: String(source.dev) + ":" + String(source.ino),
      dbBytes: Number(source.size),
      walBytes,
      fingerprint: expected,
    };
    await verify(dest, result);
    if (!child.connected || child.exitCode !== null || child.signalCode !== null)
      throw new Error("Lost database lock.");
    return result;
  } finally {
    if (child.connected) child.disconnect();
    if (child.pid !== undefined) await closed;
  }
}

function macClone(source: string, destination: string, signal: AbortSignal) {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- cp -c uses clonefile on APFS.
  if (NodeOS.platform() !== "darwin") return undefined;
  return new Promise<boolean>((resolve) =>
    NodeChildProcess.execFile("/bin/cp", ["-c", source, destination], { signal }, (error) =>
      resolve(!error),
    ),
  );
}
export async function copyBackupFile(
  source: string,
  destination: string,
  signal: AbortSignal,
  reserve: number,
  clone = macClone,
) {
  signal.throwIfAborted();
  const copied = await clone(source, destination, signal);
  if (copied === false) {
    signal.throwIfAborted();
    // cp may have left a partial file. Only retry if a full copy fits.
    await NodeFS.promises.rm(destination, { force: true });
    if ((await available(NodePath.dirname(destination))) < (await bytes(source)) + reserve)
      throw new Error(spaceError);
  }
  if (!copied) {
    signal.throwIfAborted();
    await NodeStreamPromises.pipeline(
      NodeFS.createReadStream(source),
      NodeFS.createWriteStream(destination, { flags: "wx", mode: 0o600 }),
      { signal },
    );
  }
  await syncFile(destination);
}

async function verify(
  file: string,
  expected: { dbBytes: number; walBytes: number; fingerprint: string },
) {
  if (
    (await bytes(file)) !== expected.dbBytes ||
    (await bytes(file + "-wal")) !== expected.walBytes
  )
    throw new Error("Incomplete backup.");
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true });
  try {
    const result = [];
    for (const query of queries) {
      const rows = db.prepare(query).all();
      result.push(rows);
      if (!rows.length) break;
    }
    if (JSON.stringify(result) !== expected.fingerprint)
      throw new Error("The saved database does not match the original.");
  } finally {
    db.close();
    await NodeFS.promises.rm(file + "-shm", { force: true });
  }
}

async function bytes(file: string) {
  return (
    (
      await NodeFS.promises.stat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      })
    )?.size ?? 0
  );
}

async function available(directory: string) {
  const stats = await NodeFS.promises.statfs(directory);
  return stats.bavail * stats.bsize;
}

class BackupFolderError extends Schema.TaggedError<BackupFolderError>()("BackupFolderError", {
  dir: Schema.String,
}) {
  override get message() {
    return "Move this backup folder to a safe location, then reopen Agent-Native: " + this.dir;
  }
}

const isBackupFolderError = Schema.is(BackupFolderError);
const ownedFiles = new Set(["database", "database-wal", "database-shm", "snapshot.json"]);
const metadata = new Set([".DS_Store", ".localized", "Icon\r", "Thumbs.db", "desktop.ini"]);

// Validate before changing the published name. Never recursively delete user files.
async function backupEntries(dir: string) {
  const info = await NodeFS.promises.lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info) return undefined;
  if (!info.isDirectory()) throw new BackupFolderError({ dir });
  const entries = await NodeFS.promises.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const name = entry.name;
    if (
      !entry.isFile() ||
      !(
        ownedFiles.has(name) ||
        metadata.has(name) ||
        (name.startsWith("._") && ownedFiles.has(name.slice(2)))
      )
    )
      throw new BackupFolderError({ dir });
  }
  return entries;
}

async function discardStaging(dir: string, signal?: AbortSignal) {
  const entries = await backupEntries(dir);
  if (!entries) return;
  signal?.throwIfAborted();
  for (const entry of entries) await NodeFS.promises.unlink(NodePath.join(dir, entry.name));
  await NodeFS.promises.rmdir(dir);
}

// The caller holds the server ownership lock. No application pool has opened yet.
async function snapshot(
  file: string,
  latest: number,
  target: number,
  now: number,
  signal: AbortSignal,
) {
  const directory = NodePath.dirname(file);
  const backup = file + ".before-upgrade";
  const staging = backup + ".partial";
  const manifest = "snapshot.json";
  const source = await NodeFS.promises.stat(file, { bigint: true });
  const identity = String(source.dev) + ":" + String(source.ino);
  const total = Number(source.size) + (await bytes(file + "-wal"));
  const reserve = Math.max(1024 ** 3, Math.ceil(total / 10));
  const saved = await NodeFS.promises
    .readFile(NodePath.join(backup, manifest), "utf8")
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  signal.throwIfAborted();
  let displaced = false;
  if (saved !== undefined) {
    const prior = JSON.parse(saved);
    if (!Number.isSafeInteger(prior.target))
      throw new Error("A different database owns the saved copy.");
    if (latest < prior.target && prior.identity === identity) {
      if (latest < target) {
        if ((await available(directory)) < reserve) throw new Error(spaceError);
        signal.throwIfAborted();
        await verify(NodePath.join(backup, "database"), prior);
      }
      return;
    }
    if (latest >= target && (latest < prior.target || now - prior.created < week)) return;
    await backupEntries(backup);
    await discardStaging(staging, signal);
    signal.throwIfAborted();
    if (latest < prior.target) {
      // Keep an unrelated database's original until its replacement has passed verification.
      displaced = true;
    } else {
      await NodeFS.promises.rename(backup, staging);
      await syncDirectory(directory);
      await discardStaging(staging);
    }
  } else if (latest < target && NodeFS.existsSync(backup)) {
    throw new BackupFolderError({ dir: backup });
  }
  if (latest >= target) return;
  await discardStaging(staging, signal);
  signal.throwIfAborted();
  const free = await available(directory);
  if (
    free < reserve ||
    (free < total + reserve &&
      // oxlint-disable-next-line t3code/no-global-process-runtime -- Only the Mac path attempts an APFS clone.
      (NodeOS.platform() !== "darwin" || !(await backupCanClone(file, directory))))
  ) {
    throw new Error(spaceError);
  }
  signal.throwIfAborted();
  await NodeFS.promises.mkdir(staging, { mode: 0o700 });
  try {
    signal.throwIfAborted();
    const info = await lockedCopy(file, NodePath.join(staging, "database"), signal, reserve);
    if ((await available(directory)) < reserve) throw new Error(spaceError);
    const meta = NodePath.join(staging, manifest);
    await NodeFS.promises.writeFile(meta, JSON.stringify({ ...info, target, created: now }), {
      flag: "wx",
      mode: 0o600,
    });
    await syncFile(meta);
    await syncDirectory(staging);
    signal.throwIfAborted();
    if (displaced) {
      // Never delete another profile's recovery copy. mkdtemp handles clock collisions.
      const archive = await NodeFS.promises.mkdtemp(backup + ".previous-");
      await NodeFS.promises.rename(backup, NodePath.join(archive, "saved"));
      await syncDirectory(archive);
      await syncDirectory(directory);
    }
    await NodeFS.promises.rename(staging, backup);
    await syncDirectory(directory);
  } catch (cause) {
    if ((await available(directory)) < reserve) throw new Error(spaceError, { cause });
    throw cause;
  } finally {
    await discardStaging(staging);
  }
}

export const protectDesktopUpgrade = Effect.fn("protectDesktopUpgrade")(function* (
  dbPath: string,
  target = BUILD_MIGRATION_HEAD,
) {
  const file = yield* Effect.tryPromise({
    try: async () => {
      const path = await NodeFS.promises.realpath(dbPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      return path && ((await bytes(path)) > 0 || (await bytes(path + "-wal")) > 0)
        ? path
        : undefined;
    },
    catch: (cause) =>
      new Migrator.MigrationError({
        kind: "Failed",
        cause,
        message: "Cannot open the chat database. Check folder permissions and try again.",
      }),
  });
  if (!file) return;
  const rows = recordedMigrations(file);
  if (!rows || "message" in rows) {
    const free = yield* Effect.promise(() =>
      available(NodePath.dirname(file)).catch(() => undefined),
    );
    if (free !== undefined && free < 1024 ** 3)
      return yield* new Migrator.MigrationError({ kind: "Failed", message: spaceError });
    return yield* new Migrator.MigrationError({
      kind: "Failed",
      message:
        "Cannot read the chat database. Quit other copies of Agent-Native and retry. If the database is damaged, keep it and its -wal and -shm files together and restore a complete backup in a clean folder.",
    });
  }
  const history = checkMigrationHistory(rows);
  if ("reason" in history)
    return yield* new Migrator.MigrationError({ kind: "BadState", message: history.reason });
  if (history.latest < target) yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  const now = yield* Clock.currentTimeMillis;
  const protect = Effect.callback<void, Migrator.MigrationError>((resume, signal) => {
    const pending = snapshot(file, history.latest, target, now, signal).then(
      () => resume(Effect.void),
      (cause: unknown) =>
        resume(
          Effect.fail(
            new Migrator.MigrationError({
              kind: "Failed",
              cause,
              message: isBackupFolderError(cause)
                ? cause.message
                : cause instanceof Error &&
                    (cause.message === spaceError || ("code" in cause && cause.code === "ENOSPC"))
                  ? spaceError
                  : "Could not back up your chats. Close other copies of Agent-Native, check disk space and folder permissions, then reopen the app.",
            }),
          ),
        ),
    );
    return Effect.promise(() => pending);
  });
  if (history.latest >= target) {
    yield* protect.pipe(
      Effect.catch(() => Effect.logWarning("Could not clean up the previous chat backup.")),
    );
  } else {
    yield* protect.pipe(Effect.tapError((error) => Effect.logError(error.message)));
  }
});
