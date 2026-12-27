import * as Clock from "effect/Clock";
// oxlint-disable effecttsgo/node-builtin-import -- SQLite's exclusive lock and the filesystem snapshot must share one lifetime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import { DATABASE_MIGRATIONS_STARTED_MESSAGE } from "@t3tools/shared/databaseMigrationLog";

import {
  backupCanClone,
  copyLockedDatabaseFile,
  syncDirectory,
  syncFile,
} from "../serviceLauncher.ts";
import { recordedMigrations } from "./databaseMigrationHead.ts";
import { BUILD_MIGRATION_HEAD, checkMigrationHistory } from "./Migrations.ts";

const week = 7 * 24 * 60 * 60 * 1000;
const spaceError =
  "Not enough disk space to save a copy of your chats before updating. Free up space and reopen Agent-Native. Your chats have not been upgraded.";

// Read the schema and the complete migration ledger, including committed WAL pages.
// This deliberately doesn't scan message bodies or walk every index.
function fingerprint(db: NodeSqlite.DatabaseSync) {
  return JSON.stringify([
    db.prepare("PRAGMA page_count").get(),
    db.prepare("PRAGMA schema_version").get(),
    db.prepare("SELECT name FROM sqlite_schema WHERE name = 'effect_sql_migrations'").get()
      ? db.prepare("SELECT * FROM effect_sql_migrations ORDER BY migration_id").all()
      : [],
  ]);
}

function verify(file: string, expected: string) {
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true });
  try {
    if (fingerprint(db) !== expected)
      throw new Error("The saved database does not match the original.");
  } finally {
    db.close();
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

// Never recursively delete a directory that could contain unrelated files.
async function discardStaging(dir: string) {
  const info = await NodeFS.promises.lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info) return;
  if (!info.isDirectory()) throw new Error("Unexpected backup location.");
  const entries = await NodeFS.promises.readdir(dir);
  if (
    entries.some(
      (name) => !["database", "database-wal", "database-shm", "snapshot.json"].includes(name),
    )
  )
    throw new Error("Unexpected files in backup.");
  for (const entry of entries) await NodeFS.promises.unlink(NodePath.join(dir, entry));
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
  if (saved !== undefined) {
    const prior = JSON.parse(saved);
    if (prior.identity !== identity || !Number.isSafeInteger(prior.target))
      throw new Error("A different database owns the saved copy.");
    if (latest < prior.target) {
      if (latest < target) {
        const path = NodePath.join(backup, "database");
        if (
          (await bytes(path)) !== prior.dbBytes ||
          (await bytes(path + "-wal")) !== prior.walBytes
        )
          throw new Error("Incomplete backup.");
        verify(path, prior.fingerprint);
        if ((await available(directory)) < reserve) throw new Error(spaceError);
      }
      return;
    }
    // Expire only after success, or when the next upgrade needs the slot.
    if (latest >= target && now - prior.created < week) return;
    await discardStaging(staging);
    await NodeFS.promises.rename(backup, staging);
    await discardStaging(staging);
  }
  if (latest >= target) return;
  await discardStaging(staging);
  const free = await available(directory);
  if (free < reserve || (free < total + reserve && !(await backupCanClone(file, directory)))) {
    throw new Error(spaceError);
  }
  await NodeFS.promises.mkdir(staging, { mode: 0o700 });
  try {
    const db = new NodeSqlite.DatabaseSync(file);
    try {
      // WAL mode needs exclusive locking_mode as well as BEGIN EXCLUSIVE to exclude readers.
      db.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE");
      const expected = fingerprint(db);
      const dest = NodePath.join(staging, "database");
      await copyLockedDatabaseFile(file, dest, signal);
      const walBytes = await bytes(file + "-wal");
      if (walBytes > 0) await copyLockedDatabaseFile(file + "-wal", dest + "-wal", signal);
      if ((await bytes(dest)) !== Number(source.size) || (await bytes(dest + "-wal")) !== walBytes)
        throw new Error("Incomplete backup.");
      verify(dest, expected);
      if ((await available(directory)) < reserve) throw new Error(spaceError);
      const meta = NodePath.join(staging, manifest);
      await NodeFS.promises.writeFile(
        meta,
        JSON.stringify({
          identity,
          target,
          created: now,
          dbBytes: Number(source.size),
          walBytes,
          fingerprint: expected,
        }),
        { flag: "wx", mode: 0o600 },
      );
      await syncFile(meta);
      await syncDirectory(staging);
      signal.throwIfAborted();
      await NodeFS.promises.rename(staging, backup);
      await syncDirectory(directory);
    } finally {
      db.close();
    }
  } finally {
    await discardStaging(staging);
  }
}

export const protectDesktopUpgrade = Effect.fn("protectDesktopUpgrade")(function* (
  dbPath: string,
  target = BUILD_MIGRATION_HEAD,
) {
  const file = yield* Effect.promise(() =>
    NodeFS.promises.realpath(dbPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    }),
  );
  if (
    !file ||
    ((yield* Effect.promise(() => bytes(file))) === 0 &&
      (yield* Effect.promise(() => bytes(file + "-wal"))) === 0)
  )
    return;
  const rows = recordedMigrations(file);
  if (!rows || "message" in rows)
    return yield* new Migrator.MigrationError({
      kind: "Failed",
      message: "Cannot read the chat database. Close other copies of Agent-Native and try again.",
    });
  const history = checkMigrationHistory(rows);
  if ("reason" in history)
    return yield* new Migrator.MigrationError({ kind: "BadState", message: history.reason });
  if (history.latest < target) yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  const now = yield* Clock.currentTimeMillis;
  const protect = Effect.tryPromise({
    try: (signal) => snapshot(file, history.latest, target, now, signal),
    catch: (cause) =>
      new Migrator.MigrationError({
        kind: "Failed",
        cause,
        message:
          cause instanceof Error &&
          (cause.message === spaceError || ("code" in cause && cause.code === "ENOSPC"))
            ? spaceError
            : "Could not back up your chats. Close other copies of Agent-Native, check disk space and folder permissions, then reopen the app.",
      }),
  }).pipe(Effect.uninterruptible);
  if (history.latest >= target) {
    yield* protect.pipe(
      Effect.catch(() => Effect.logWarning("Could not clean up the previous chat backup.")),
    );
  } else {
    yield* protect.pipe(Effect.tapError((error) => Effect.logError(error.message)));
  }
});
