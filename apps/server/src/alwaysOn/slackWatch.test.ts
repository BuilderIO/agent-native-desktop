import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { AlwaysOnError } from "@t3tools/contracts/alwaysOn";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { AlwaysOnSlackWatchStore, layer as storeLayer } from "./AlwaysOnSlackWatchStore.ts";
import { AlwaysOnSlackWatch, layer as watchLayer } from "./slackWatch.ts";

const testLayer = storeLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const ensureTable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS always_on_slack_cursors (
    channel_id TEXT PRIMARY KEY,
    last_ts TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
});

it.effect("reports that Slack watch is disconnected for subscribed channels", () =>
  Effect.gen(function* () {
    const watch = yield* AlwaysOnSlackWatch;
    const result = yield* Effect.result(
      watch.readSubscribed({ channels: [{ channelId: "C_TRUST_FIXTURE" }] }),
    );
    assert.deepStrictEqual(
      result,
      Result.fail(
        new AlwaysOnError({
          code: "unavailable",
          message: "Slack not connected for Assistant channel watch.",
        }),
      ),
    );
    assert.deepStrictEqual(yield* watch.readSubscribed({ channels: [] }), []);
  }).pipe(Effect.provide(watchLayer)),
);

it.effect("persists a per-channel cursor", () =>
  Effect.gen(function* () {
    yield* ensureTable;
    const store = yield* AlwaysOnSlackWatchStore;
    assert.isNull(yield* store.getCursor("C_TRUST_FIXTURE"));
    const last = "1732900900.000200";
    yield* store.setCursor({
      channelId: "C_TRUST_FIXTURE",
      lastTs: last,
      updatedAtIso: "2026-11-30T00:00:00.000Z",
    });
    assert.strictEqual(yield* store.getCursor("C_TRUST_FIXTURE"), last);
  }).pipe(Effect.provide(testLayer)),
);
