// oxlint-disable effecttsgo/node-builtin-import -- exercise real files, process death and SQLite locking.
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runMigrations, BUILD_MIGRATION_HEAD } from "./Migrations.ts";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import * as NodeSqlite from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { afterEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as TestClock from "effect/testing/TestClock";
import { protectDesktopUpgrade, copyBackupFile } from "./desktopUpgradeBackup.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "upgrade-"));
  dirs.push(dir);
  const file = NodePath.join(dir, "statev2.sqlite");
  const db = new NodeSqlite.DatabaseSync(file);
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE effect_sql_migrations(migration_id INTEGER PRIMARY KEY, name TEXT); INSERT INTO effect_sql_migrations VALUES(1,'first'); CREATE TABLE chats(body TEXT); INSERT INTO chats VALUES ('before')",
  );
  db.close();
  const backup = file + ".before-upgrade";
  return {
    dir,
    file,
    backup,
    saved: NodePath.join(backup, "database"),
    run: () => protectDesktopUpgrade(file, 3),
  };
}
function rows(file: string) {
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare("SELECT body FROM chats ORDER BY rowid")
      .all()
      .map((r) => r.body);
  } finally {
    db.close();
  }
}
it.effect(
  "restores the original database including a committed WAL after a crash during upgrade",
  () =>
    Effect.gen(function* () {
      const { dir, file, backup, saved, run } = fixture();
      // Leave a WAL without an open reader, as after an abrupt quit.
      const child = NodeChildProcess.spawnSync(
        process.execPath,
        [
          "-e",
          `const db=new (require("node:sqlite").DatabaseSync)("statev2.sqlite");db.exec("INSERT INTO chats VALUES ('日本')");process.exit(0)`,
        ],
        { cwd: dir },
      );
      expect(child.status).toBe(0);
      expect(NodeFS.statSync(file + "-wal").size).toBeGreaterThan(0);
      const original = [file, file + "-wal"].map((path) => NodeFS.readFileSync(path));
      const stat = NodeFS.statfsSync(file);
      const space = vi
        .spyOn(NodeFS.promises, "statfs")
        .mockResolvedValueOnce(stat)
        .mockResolvedValue({ ...stat, bavail: 0 });
      expect((yield* Effect.flip(run())).message).toMatch(/Free up space/);
      space.mockRestore();
      expect([file, file + "-wal"].map((path) => NodeFS.readFileSync(path))).toEqual(original);
      expect(NodeFS.existsSync(backup)).toBe(false);
      yield* run();
      const db = new NodeSqlite.DatabaseSync(file);
      db.exec("INSERT INTO effect_sql_migrations VALUES (2,'second'); DELETE FROM chats");
      db.close();
      yield* run();
      expect(NodeFS.existsSync(saved + "-shm")).toBe(false);
      const restored = NodePath.join(dir, "restore");
      NodeFS.cpSync(backup, restored, { recursive: true });
      expect(rows(NodePath.join(restored, "database"))).toEqual(["before", "日本"]);
      expect(rows(saved)).toEqual(["before", "日本"]);
      NodeFS.renameSync(file, file + ".moved");
      NodeFS.copyFileSync(saved, file);
      NodeFS.copyFileSync(saved + "-wal", file + "-wal");
      yield* run();
      expect(rows(saved)).toEqual(["before", "日本"]);
    }),
);
it.effect("refuses a disk without headroom before changing the original", () =>
  Effect.gen(function* () {
    const { file, backup, run } = fixture();
    const before = NodeFS.readFileSync(file);
    vi.spyOn(NodeFS.promises, "statfs").mockResolvedValue({
      ...NodeFS.statfsSync(file),
      bavail: 0,
    });
    expect((yield* Effect.flip(run())).message).toMatch(/Free up space/);
    expect(NodeFS.existsSync(backup)).toBe(false);
    expect(NodeFS.readFileSync(file)).toEqual(before);
  }),
);
it.effect(
  "discards interrupted staging, refuses another reader and retries from the original",
  () =>
    Effect.gen(function* () {
      const { file, backup, saved, run } = fixture();
      NodeFS.mkdirSync(backup + ".partial");
      NodeFS.writeFileSync(backup + ".partial/database", "truncated");
      const other = new NodeSqlite.DatabaseSync(file);
      try {
        other.exec("BEGIN; SELECT * FROM chats");
        expect((yield* Effect.flip(run())).message).toMatch(/back up/);
        expect(NodeFS.existsSync(backup)).toBe(false);
      } finally {
        other.close();
      }
      yield* run();
      expect(rows(saved)).toEqual(["before"]);
    }),
);
it.effect("expires the copy only after reaching the target", () =>
  Effect.gen(function* () {
    const { file, backup, run } = fixture();
    yield* run();
    NodeFS.writeFileSync(NodePath.join(backup, ".DS_Store"), "");
    yield* TestClock.adjust("8 days");
    yield* run();
    expect(NodeFS.existsSync(backup)).toBe(true);
    const db = new NodeSqlite.DatabaseSync(file);
    db.exec("INSERT INTO effect_sql_migrations VALUES (2,'second'),(3,'last')");
    db.close();
    yield* run();
    expect(NodeFS.existsSync(backup)).toBe(false);
  }),
);

it.effect("does not start another step after losing a backup file", () =>
  Effect.gen(function* () {
    const { run, saved } = fixture();
    yield* run();
    NodeFS.unlinkSync(saved);
    expect((yield* Effect.flip(run())).message).toMatch(/back up/);
  }),
);

it.effect("protects a real pending migration and skips new and current databases", () =>
  Effect.gen(function* () {
    const { file, backup, saved } = fixture();
    NodeFS.unlinkSync(file);
    yield* protectDesktopUpgrade(file);
    expect(NodeFS.existsSync(backup)).toBe(false);
    const migrate = (toMigrationInclusive: number) =>
      runMigrations({ toMigrationInclusive }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: file })),
      );
    yield* migrate(BUILD_MIGRATION_HEAD - 1);
    yield* protectDesktopUpgrade(file);
    yield* migrate(BUILD_MIGRATION_HEAD);
    const db = new NodeSqlite.DatabaseSync(saved, { readOnly: true });
    try {
      expect(
        db.prepare("SELECT max(migration_id) AS id FROM effect_sql_migrations").get()?.id,
      ).toBe(BUILD_MIGRATION_HEAD - 1);
    } finally {
      db.close();
    }
    NodeFS.renameSync(backup, backup + ".restored");
    yield* protectDesktopUpgrade(file);
    expect(NodeFS.existsSync(backup)).toBe(false);
  }),
);

it.effect("waits for interrupted staging to be cleaned before releasing ownership", () =>
  Effect.gen(function* () {
    const { file, backup, run } = fixture();
    const staged = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const stats = NodeFS.statfsSync(file);
    const spy = vi
      .spyOn(NodeFS.promises, "statfs")
      .mockResolvedValueOnce(stats)
      .mockImplementationOnce(async () => {
        staged.resolve();
        await release.promise;
        return stats;
      });
    const task = yield* run().pipe(Effect.forkChild);
    yield* Effect.promise(() => staged.promise);
    const stop = yield* Fiber.interrupt(task).pipe(Effect.forkChild({ startImmediately: true }));
    release.resolve();
    yield* Fiber.join(stop);
    spy.mockRestore();
    expect(NodeFS.existsSync(backup)).toBe(false);
    expect(NodeFS.existsSync(backup + ".partial")).toBe(false);
    yield* run();
    expect(NodeFS.existsSync(backup)).toBe(true);
  }),
);

it.effect("leaves an occupied backup in place and handles filesystem metadata", () =>
  Effect.gen(function* () {
    const { file, backup, run } = fixture();
    yield* run();
    const db = new NodeSqlite.DatabaseSync(file);
    db.exec("INSERT INTO effect_sql_migrations VALUES(2,'second'),(3,'third')");
    db.close();
    const note = NodePath.join(backup, "notes.txt");
    for (const name of ["._database", "Thumbs.db", "notes.txt"])
      NodeFS.writeFileSync(NodePath.join(backup, name), "keep");
    yield* TestClock.adjust("8 days");
    yield* run();
    expect(NodeFS.readFileSync(note, "utf8")).toBe("keep");
    expect((yield* Effect.flip(protectDesktopUpgrade(file, 4))).message).toContain(backup);
    expect(NodeFS.existsSync(backup + ".partial")).toBe(false);
    NodeFS.unlinkSync(note);
    yield* protectDesktopUpgrade(file, 4);
    expect(NodeFS.existsSync(backup)).toBe(true);
  }),
);

it.effect("keeps the published backup on a full disk through retries and repeated restores", () =>
  Effect.gen(function* () {
    const { file, backup, saved, run } = fixture();
    yield* run();
    const original = NodeFS.statSync(saved).ino;
    const spy = vi
      .spyOn(NodeFS.promises, "statfs")
      .mockResolvedValue({ ...NodeFS.statfsSync(file), bavail: 0 });
    expect((yield* Effect.flip(run())).message).toMatch(/Free up space/);
    NodeFS.renameSync(file, file + ".first");
    NodeFS.copyFileSync(saved, file);
    expect((yield* Effect.flip(run())).message).toMatch(/Free up space/);
    expect(NodeFS.statSync(saved).ino).toBe(original);
    spy.mockRestore();
    yield* run();
    NodeFS.renameSync(file, file + ".second");
    NodeFS.copyFileSync(saved, file);
    yield* run();
    expect(rows(saved)).toEqual(["before"]);
    expect(NodeFS.existsSync(backup + ".partial")).toBe(false);
  }),
);

it("replaces a failed partial clone with a full copy", async () => {
  const { file, dir } = fixture();
  const dest = NodePath.join(dir, "copy");
  await copyBackupFile(file, dest, new AbortController().signal, 0, async () => {
    await NodeFS.promises.writeFile(dest, "partial");
    return false;
  });
  expect(NodeFS.readFileSync(dest)).toEqual(NodeFS.readFileSync(file));
});

it.effect("cancelling during the manifest read leaves the completed backup in place", () =>
  Effect.gen(function* () {
    const { file, saved, backup, run } = fixture();
    yield* run();
    const db = new NodeSqlite.DatabaseSync(file);
    db.exec("INSERT INTO effect_sql_migrations VALUES (2,'second'),(3,'last')");
    db.close();
    const manifest = NodeFS.readFileSync(NodePath.join(backup, "snapshot.json"), "utf8");
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.spyOn(NodeFS.promises, "readFile").mockImplementationOnce(async () => {
      reading.resolve();
      await release.promise;
      return manifest;
    });
    const task = yield* protectDesktopUpgrade(file, 4).pipe(Effect.forkChild);
    yield* Effect.promise(() => reading.promise);
    const stop = yield* Fiber.interrupt(task).pipe(Effect.forkChild({ startImmediately: true }));
    release.resolve();
    yield* Fiber.join(stop);
    expect(rows(saved)).toEqual(["before"]);
    expect(NodeFS.existsSync(backup + ".partial")).toBe(false);
  }),
);
