import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { AlwaysOnSlackWatchStore, layer as storeLayer } from "./AlwaysOnSlackWatchStore.ts";
import { SLACK_WATCH_FIXTURE } from "./slackWatchFixtures.ts";

const compareTs = (left: string, right: string) =>
  Number.parseFloat(left) - Number.parseFloat(right);

const messagesSince = (channelId: string, oldest: string | null) => {
  const channel = SLACK_WATCH_FIXTURE.channels[channelId];
  if (channel === undefined) return [];
  return oldest === null
    ? channel.messages
    : channel.messages.filter((message) => compareTs(message.ts, oldest) > 0);
};

const testLayer = storeLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const ensureTable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS always_on_slack_cursors (
    channel_id TEXT PRIMARY KEY,
    last_ts TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
});

it("returns only fixture messages after a cursor", () => {
  const all = messagesSince("C_TRUST_FIXTURE", null);
  assert.strictEqual(all.length, 2);
  const afterFirst = messagesSince("C_TRUST_FIXTURE", all[0]!.ts);
  assert.strictEqual(afterFirst.length, 1);
  assert.strictEqual(afterFirst[0]?.ts, all[1]?.ts);
});

it.effect("persists a per-channel cursor", () =>
  Effect.gen(function* () {
    yield* ensureTable;
    const store = yield* AlwaysOnSlackWatchStore;
    assert.isNull(yield* store.getCursor("C_TRUST_FIXTURE"));
    const last = SLACK_WATCH_FIXTURE.channels.C_TRUST_FIXTURE?.messages.at(-1)?.ts;
    assert.isNotNull(last);
    yield* store.setCursor({
      channelId: "C_TRUST_FIXTURE",
      lastTs: last!,
      updatedAtIso: "2026-11-30T00:00:00.000Z",
    });
    assert.strictEqual(yield* store.getCursor("C_TRUST_FIXTURE"), last);
  }).pipe(Effect.provide(testLayer)),
);
