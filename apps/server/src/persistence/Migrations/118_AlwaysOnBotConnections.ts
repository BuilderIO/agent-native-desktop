import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE always_on_bots ADD COLUMN handle TEXT`;
  yield* sql`ALTER TABLE always_on_bots ADD COLUMN color TEXT NOT NULL DEFAULT 'blue'`;
  yield* sql`ALTER TABLE always_on_bots ADD COLUMN allow_teammate_mentions INTEGER NOT NULL DEFAULT 1`;
  yield* sql`ALTER TABLE always_on_bots ADD COLUMN connected_apps TEXT NOT NULL DEFAULT '[]'`;
  yield* sql`CREATE UNIQUE INDEX always_on_bots_handle_idx ON always_on_bots(handle)`;
});
