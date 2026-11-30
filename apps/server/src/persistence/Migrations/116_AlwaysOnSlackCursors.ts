import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE always_on_slack_cursors (
    channel_id TEXT PRIMARY KEY,
    last_ts TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
});
