import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE app_action_receipts (
    id TEXT PRIMARY KEY, app TEXT NOT NULL, app_url TEXT NOT NULL,
    action TEXT NOT NULL, args_json TEXT NOT NULL, undone_at TEXT
  )`;
});
