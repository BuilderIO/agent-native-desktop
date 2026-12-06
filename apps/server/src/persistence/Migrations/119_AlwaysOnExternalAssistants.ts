import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE always_on_bots ADD COLUMN external_provider TEXT`;
  yield* sql`ALTER TABLE always_on_bots ADD COLUMN avatar_seed TEXT`;
});
