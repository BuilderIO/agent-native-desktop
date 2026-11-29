// Bots and the proactive feed. Pacing decisions live in @t3tools/shared/alwaysOnPolicy; this only
// reads and writes rows, so every caller sees the same window of recent cards.
import {
  AlwaysOnError,
  AlwaysOnWake,
  type AlwaysOnBot,
  type AlwaysOnBotId,
  type AlwaysOnFeedItem,
  type AlwaysOnFeedItemId,
  type AlwaysOnFeedStatus,
  ModelSelection,
  ProactiveCard,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import type { AlwaysOnAlertCard, AlwaysOnRecentCard } from "@t3tools/shared/alwaysOnPolicy";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { decodeBotRow, decodeFeedRow, type BotRow, type FeedRow } from "./rows.ts";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const isoAt = (epochMs: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMs));

export interface NewFeedItem {
  readonly id: AlwaysOnFeedItemId;
  readonly botId: AlwaysOnBotId;
  readonly threadId: ThreadId;
  readonly card: ProactiveCard;
  readonly status: Extract<AlwaysOnFeedStatus, "delivered" | "held">;
  readonly createdAtMs: number;
  readonly releaseAtMs: number | null;
}

export interface FeedScope {
  /** Omitted: every item in scope. */
  readonly itemId?: AlwaysOnFeedItemId | undefined;
  readonly botId?: AlwaysOnBotId | undefined;
}

export class AlwaysOnStore extends Context.Service<
  AlwaysOnStore,
  {
    readonly listBots: Effect.Effect<ReadonlyArray<AlwaysOnBot>, AlwaysOnError>;
    readonly getBot: (id: AlwaysOnBotId) => Effect.Effect<AlwaysOnBot | null, AlwaysOnError>;
    readonly botForThread: (threadId: ThreadId) => Effect.Effect<AlwaysOnBot | null, AlwaysOnError>;
    readonly saveBot: (bot: AlwaysOnBot) => Effect.Effect<void, AlwaysOnError>;
    readonly deleteBot: (id: AlwaysOnBotId) => Effect.Effect<void, AlwaysOnError>;
    readonly bindBotThread: (input: {
      readonly id: AlwaysOnBotId;
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
    }) => Effect.Effect<void, AlwaysOnError>;
    readonly insertCard: (item: NewFeedItem) => Effect.Effect<void, AlwaysOnError>;
    /** Cards accepted in the last day, for the pacing windows. Dismissed cards still count. */
    readonly recentCards: (
      nowMs: number,
    ) => Effect.Effect<ReadonlyArray<AlwaysOnRecentCard>, AlwaysOnError>;
    readonly listFeed: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<AlwaysOnFeedItem>, AlwaysOnError>;
    readonly unreadCount: Effect.Effect<number, AlwaysOnError>;
    readonly markRead: (scope: FeedScope, nowIso: string) => Effect.Effect<number, AlwaysOnError>;
    readonly dismiss: (scope: FeedScope, nowIso: string) => Effect.Effect<number, AlwaysOnError>;
    /** Held cards whose quiet hours ended, oldest first. */
    readonly heldDue: (
      nowMs: number,
    ) => Effect.Effect<ReadonlyArray<AlwaysOnFeedItem>, AlwaysOnError>;
    readonly releaseHeld: (
      ids: ReadonlyArray<AlwaysOnFeedItemId>,
    ) => Effect.Effect<void, AlwaysOnError>;
    /** The next release among held cards, so the service can sleep until then. */
    readonly nextHeldReleaseMs: Effect.Effect<number | null, AlwaysOnError>;
    /** Cards the alert gate may turn into a phone alert for this thread; null for any other thread. */
    readonly alertCardsForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<AlwaysOnAlertCard> | null, AlwaysOnError>;
  }
>()("t3/alwaysOn/AlwaysOnStore") {}

const storageError = (message: string) => (cause: unknown) => new AlwaysOnError({ message, cause });

const encodeWakes = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(AlwaysOnWake)));
const encodeModel = Schema.encodeEffect(Schema.NullOr(Schema.fromJsonString(ModelSelection)));
const encodeCard = Schema.encodeEffect(Schema.fromJsonString(ProactiveCard));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fail = storageError("Always-on storage failed.");

  const scopeWhere = (scope: FeedScope) =>
    sql.and([
      sql`status != 'dismissed'`,
      ...(scope.itemId === undefined ? [] : [sql`id = ${scope.itemId}`]),
      ...(scope.botId === undefined ? [] : [sql`bot_id = ${scope.botId}`]),
    ]);

  const listBots =
    sql<BotRow>`SELECT * FROM always_on_bots ORDER BY is_default DESC, created_at ASC`.pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, decodeBotRow)),
      Effect.mapError(fail),
    );

  const getBot: AlwaysOnStore["Service"]["getBot"] = (id) =>
    sql<BotRow>`SELECT * FROM always_on_bots WHERE id = ${id}`.pipe(
      Effect.flatMap(([row]) => (row === undefined ? Effect.succeed(null) : decodeBotRow(row))),
      Effect.mapError(fail),
    );

  const botForThread: AlwaysOnStore["Service"]["botForThread"] = (threadId) =>
    sql<BotRow>`SELECT * FROM always_on_bots WHERE thread_id = ${threadId}`.pipe(
      Effect.flatMap(([row]) => (row === undefined ? Effect.succeed(null) : decodeBotRow(row))),
      Effect.mapError(fail),
    );

  const saveBot: AlwaysOnStore["Service"]["saveBot"] = Effect.fn("AlwaysOnStore.saveBot")(
    function* (bot) {
      const wakes = yield* encodeWakes(bot.wakes);
      const model = yield* encodeModel(bot.modelSelection);
      yield* sql`
        INSERT INTO always_on_bots (
          id, name, icon, is_default, instructions, proactive, wakes,
          thread_id, project_id, model_selection, created_at, updated_at
        ) VALUES (
          ${bot.id}, ${bot.name}, ${bot.icon}, ${bot.isDefault ? 1 : 0}, ${bot.instructions},
          ${bot.proactive ? 1 : 0}, ${wakes}, ${bot.threadId}, ${bot.projectId}, ${model},
          ${bot.createdAt}, ${bot.updatedAt}
        )
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name, icon = excluded.icon, instructions = excluded.instructions,
          proactive = excluded.proactive, wakes = excluded.wakes,
          thread_id = excluded.thread_id, project_id = excluded.project_id,
          model_selection = excluded.model_selection, updated_at = excluded.updated_at`;
    },
    (effect) => Effect.mapError(effect, fail),
  );

  const deleteBot: AlwaysOnStore["Service"]["deleteBot"] = (id) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM always_on_feed WHERE bot_id = ${id}`;
          yield* sql`DELETE FROM always_on_bots WHERE id = ${id}`;
        }),
      )
      .pipe(Effect.mapError(fail));

  const bindBotThread: AlwaysOnStore["Service"]["bindBotThread"] = (input) =>
    sql`UPDATE always_on_bots SET thread_id = ${input.threadId}, project_id = ${input.projectId}
        WHERE id = ${input.id}`.pipe(Effect.asVoid, Effect.mapError(fail));

  const insertCard: AlwaysOnStore["Service"]["insertCard"] = Effect.fn("AlwaysOnStore.insertCard")(
    function* (item) {
      const card = yield* encodeCard(item.card);
      yield* sql`INSERT INTO always_on_feed ${sql.insert({
        id: item.id,
        bot_id: item.botId,
        thread_id: item.threadId,
        card,
        dedupe_key: item.card.dedupeKey ?? null,
        status: item.status,
        created_at: isoAt(item.createdAtMs),
        created_at_ms: item.createdAtMs,
        release_at: item.releaseAtMs === null ? null : isoAt(item.releaseAtMs),
        release_at_ms: item.releaseAtMs,
        read_at: null,
      })}`;
    },
    (effect) => Effect.mapError(effect, fail),
  );

  const recentCards: AlwaysOnStore["Service"]["recentCards"] = (nowMs) =>
    sql<{ readonly created_at_ms: number; readonly dedupe_key: string | null }>`
      SELECT created_at_ms, dedupe_key FROM always_on_feed WHERE created_at_ms > ${nowMs - WEEK_MS}`.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({ createdAtMs: row.created_at_ms, dedupeKey: row.dedupe_key })),
      ),
      Effect.mapError(fail),
    );

  const listFeed: AlwaysOnStore["Service"]["listFeed"] = (limit) =>
    sql<FeedRow>`SELECT * FROM always_on_feed WHERE status != 'dismissed'
      ORDER BY created_at_ms DESC LIMIT ${limit}`.pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, decodeFeedRow)),
      Effect.mapError(fail),
    );

  const unreadCount = sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM always_on_feed WHERE status != 'dismissed' AND read_at IS NULL`.pipe(
    Effect.map(([row]) => row?.count ?? 0),
    Effect.mapError(fail),
  );

  const markRead: AlwaysOnStore["Service"]["markRead"] = (scope, nowIso) =>
    sql<{ readonly id: string }>`UPDATE always_on_feed SET read_at = ${nowIso}
      WHERE read_at IS NULL AND ${scopeWhere(scope)} RETURNING id`.pipe(
      Effect.map((rows) => rows.length),
      Effect.mapError(fail),
    );

  const dismiss: AlwaysOnStore["Service"]["dismiss"] = (scope, nowIso) =>
    sql<{ readonly id: string }>`UPDATE always_on_feed
      SET status = 'dismissed', read_at = COALESCE(read_at, ${nowIso})
      WHERE ${scopeWhere(scope)} RETURNING id`.pipe(
      Effect.map((rows) => rows.length),
      Effect.mapError(fail),
    );

  const heldDue: AlwaysOnStore["Service"]["heldDue"] = (nowMs) =>
    sql<FeedRow>`SELECT * FROM always_on_feed
      WHERE status = 'held' AND release_at_ms <= ${nowMs} ORDER BY created_at_ms ASC`.pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, decodeFeedRow)),
      Effect.mapError(fail),
    );

  const releaseHeld: AlwaysOnStore["Service"]["releaseHeld"] = (ids) =>
    ids.length === 0
      ? Effect.void
      : sql`UPDATE always_on_feed SET status = 'delivered'
          WHERE status = 'held' AND ${sql.in("id", ids)}`.pipe(
          Effect.asVoid,
          Effect.mapError(fail),
        );

  const nextHeldReleaseMs = sql<{ readonly next: number | null }>`
    SELECT MIN(release_at_ms) AS next FROM always_on_feed WHERE status = 'held'`.pipe(
    Effect.map(([row]) => row?.next ?? null),
    Effect.mapError(fail),
  );

  const alertCardsForThread: AlwaysOnStore["Service"]["alertCardsForThread"] = Effect.fn(
    "AlwaysOnStore.alertCardsForThread",
  )(
    function* (threadId) {
      const [bot] = yield* sql<{ readonly id: string }>`
        SELECT id FROM always_on_bots WHERE thread_id = ${threadId}`;
      if (bot === undefined) return null;
      const rows = yield* sql<FeedRow>`SELECT * FROM always_on_feed
        WHERE thread_id = ${threadId} AND status IN ('delivered', 'held')
        ORDER BY created_at_ms DESC LIMIT 20`;
      return yield* Effect.forEach(rows, (row) =>
        decodeFeedRow(row).pipe(
          Effect.map((item): AlwaysOnAlertCard => ({
            createdAtMs: row.created_at_ms,
            held: item.status === "held",
            releaseAtMs: row.release_at_ms,
            title: item.card.title,
            summary: item.card.summary,
          })),
        ),
      );
    },
    (effect) => Effect.mapError(effect, fail),
  );

  return AlwaysOnStore.of({
    listBots,
    getBot,
    botForThread,
    saveBot,
    deleteBot,
    bindBotThread,
    insertCard,
    recentCards,
    listFeed,
    unreadCount,
    markRead,
    dismiss,
    heldDue,
    releaseHeld,
    nextHeldReleaseMs,
    alertCardsForThread,
  });
});

export const layer = Layer.effect(AlwaysOnStore, make);
