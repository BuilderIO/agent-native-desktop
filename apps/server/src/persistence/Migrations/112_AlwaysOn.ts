import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE always_on_bots (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0, instructions TEXT NOT NULL DEFAULT '',
    proactive INTEGER NOT NULL DEFAULT 1, wakes TEXT NOT NULL DEFAULT '[]',
    thread_id TEXT, project_id TEXT, model_selection TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`;
  yield* sql`CREATE TABLE always_on_feed (
    id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, thread_id TEXT NOT NULL,
    card TEXT NOT NULL, dedupe_key TEXT, status TEXT NOT NULL,
    created_at TEXT NOT NULL, created_at_ms INTEGER NOT NULL,
    release_at TEXT, release_at_ms INTEGER, read_at TEXT
  )`;
  // The pacing windows and the alert gate both read the newest cards first.
  yield* sql`CREATE INDEX always_on_feed_created_idx ON always_on_feed(created_at_ms)`;
  yield* sql`CREATE INDEX always_on_feed_thread_idx ON always_on_feed(thread_id, created_at_ms)`;
});
