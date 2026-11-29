import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Titles and addresses of visited pages only; page bodies and screenshots never go in SQL.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS browser_memory (
      entry_id TEXT PRIMARY KEY,
      url TEXT NOT NULL UNIQUE,
      site TEXT NOT NULL,
      title TEXT NOT NULL,
      first_visited_at TEXT NOT NULL,
      last_visited_at TEXT NOT NULL,
      visit_count INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_browser_memory_last_visited
    ON browser_memory(last_visited_at DESC)
  `;
});
