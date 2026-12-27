// oxlint-disable effecttsgo/node-builtin-import -- exercise real files, process death and SQLite locking.
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runMigrations, BUILD_MIGRATION_HEAD } from "./Migrations.ts";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import * as NodeSqlite from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as TestClock from "effect/testing/TestClock";
import { protectDesktopUpgrade } from "./desktopUpgradeBackup.ts";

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
      yield* run();
      const db = new NodeSqlite.DatabaseSync(file);
      db.exec("INSERT INTO effect_sql_migrations VALUES (2,'second'); DELETE FROM chats");
      db.close();
      yield* run();
      const restored = NodePath.join(dir, "restore");
      NodeFS.cpSync(backup, restored, { recursive: true, filter: (p) => !p.endsWith("-shm") });
      expect(rows(NodePath.join(restored, "database"))).toEqual(["before", "日本"]);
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
