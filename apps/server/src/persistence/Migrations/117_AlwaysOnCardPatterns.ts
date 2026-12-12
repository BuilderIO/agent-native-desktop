import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE always_on_feed ADD COLUMN accepted_action_index INTEGER`;
  yield* sql`ALTER TABLE always_on_feed ADD COLUMN auto_handled INTEGER NOT NULL DEFAULT 0`;
  yield* sql`CREATE TABLE always_on_card_patterns (
    key TEXT PRIMARY KEY, bot_id TEXT NOT NULL, label TEXT NOT NULL, action_label TEXT NOT NULL,
    accept_count INTEGER NOT NULL, last_accepted_id TEXT, graduated INTEGER NOT NULL DEFAULT 0
  )`;
  yield* sql`CREATE INDEX always_on_card_patterns_last_accepted_idx ON always_on_card_patterns(last_accepted_id)`;
  yield* sql`CREATE INDEX always_on_card_patterns_bot_idx ON always_on_card_patterns(bot_id)`;
});
