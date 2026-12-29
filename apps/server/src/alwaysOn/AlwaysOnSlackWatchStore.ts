import { AlwaysOnError } from "@t3tools/contracts/alwaysOn";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

const storageError = (message: string) => (cause: unknown) => new AlwaysOnError({ message, cause });

interface CursorRow {
  readonly channel_id: string;
  readonly last_ts: string;
  readonly updated_at: string;
}

export class AlwaysOnSlackWatchStore extends Context.Service<
  AlwaysOnSlackWatchStore,
  {
    readonly getCursor: (channelId: string) => Effect.Effect<string | null, AlwaysOnError>;
    readonly setCursor: (input: {
      readonly channelId: string;
      readonly lastTs: string;
      readonly updatedAtIso: string;
    }) => Effect.Effect<void, AlwaysOnError>;
  }
>()("t3/alwaysOn/AlwaysOnSlackWatchStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fail = storageError("Slack watch cursor storage failed.");

  const getCursor: AlwaysOnSlackWatchStore["Service"]["getCursor"] = (channelId) =>
    sql<CursorRow>`SELECT last_ts FROM always_on_slack_cursors WHERE channel_id = ${channelId}`.pipe(
      Effect.map((rows) => rows[0]?.last_ts ?? null),
      Effect.mapError(fail),
    );

  const setCursor: AlwaysOnSlackWatchStore["Service"]["setCursor"] = Effect.fn(
    "AlwaysOnSlackWatchStore.setCursor",
  )(
    function* (input) {
      yield* sql`
      INSERT INTO always_on_slack_cursors (channel_id, last_ts, updated_at)
      VALUES (${input.channelId}, ${input.lastTs}, ${input.updatedAtIso})
      ON CONFLICT(channel_id) DO UPDATE SET
        last_ts = excluded.last_ts,
        updated_at = excluded.updated_at`;
    },
    (effect) => Effect.mapError(effect, fail),
  );

  return AlwaysOnSlackWatchStore.of({ getCursor, setCursor });
});

export const layer = Layer.effect(AlwaysOnSlackWatchStore, make);
