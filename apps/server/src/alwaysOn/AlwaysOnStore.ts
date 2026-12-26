// Bots and the proactive feed. Pacing decisions live in @t3tools/shared/alwaysOnPolicy; this only
// reads and writes rows, so every caller sees the same window of recent cards.
import {
  AlwaysOnError,
  AlwaysOnWake,
  type AlwaysOnBot,
  type AlwaysOnBotId,
  type AlwaysOnCardPattern,
  type AlwaysOnFeedItem,
  type AlwaysOnFeedItemId,
  type AlwaysOnFeedStatus,
  ProactiveCard,
} from "@t3tools/contracts/alwaysOn";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  alwaysOnCardPattern,
  alwaysOnRepeatableAction,
  canGraduateAlwaysOnPattern,
  type AlwaysOnAlertCard,
  type AlwaysOnRecentCard,
} from "@t3tools/shared/alwaysOnPolicy";
import {
  isWorkflowSuggestion,
  WEEKLY_WORKFLOW_CARD_PREFIX,
  WORKFLOW_CARD_PREFIX,
} from "@t3tools/shared/workflowDiscovery";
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

interface PatternRow extends AlwaysOnCardPattern {
  readonly action_label: string;
  readonly accept_count: number;
  readonly last_accepted_id: string | null;
  readonly graduated: number;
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
    readonly insertWorkflowCards: (
      items: ReadonlyArray<NewFeedItem>,
    ) => Effect.Effect<void, AlwaysOnError>;
    readonly workflowHistory: (
      botId: AlwaysOnBotId,
      sinceMs: number,
      keys: ReadonlyArray<string>,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly key: string; readonly createdAtMs: number }>,
      AlwaysOnError
    >;
    /** Cards accepted in the last day, for the pacing windows. Dismissed cards still count. */
    readonly recentCards: (
      nowMs: number,
    ) => Effect.Effect<ReadonlyArray<AlwaysOnRecentCard>, AlwaysOnError>;
    readonly listFeed: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<AlwaysOnFeedItem>, AlwaysOnError>;
    readonly getFeedItem: (
      scope: FeedScope & { itemId: AlwaysOnFeedItemId },
    ) => Effect.Effect<AlwaysOnFeedItem | null, AlwaysOnError>;
    readonly acceptCard: (
      item: NewFeedItem | AlwaysOnFeedItem,
      index: number,
      nowIso: string,
      autonomous: boolean,
    ) => Effect.Effect<number, AlwaysOnError>;
    readonly changePattern: (
      item: AlwaysOnFeedItem,
      action: "graduate" | "decline",
    ) => Effect.Effect<number, AlwaysOnError>;
    readonly revokePattern: (key: string) => Effect.Effect<number, AlwaysOnError>;
    readonly autonomousAction: (
      botId: AlwaysOnBotId,
      card: ProactiveCard,
    ) => Effect.Effect<number | undefined, AlwaysOnError>;
    readonly autoHandlePatterns: Effect.Effect<ReadonlyArray<AlwaysOnCardPattern>, AlwaysOnError>;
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
          thread_id, project_id, model_selection, created_at, updated_at,
          handle, color, allow_teammate_mentions, external_provider, avatar_seed
        ) VALUES (
          ${bot.id}, ${bot.name}, ${bot.icon}, ${bot.isDefault ? 1 : 0}, ${bot.instructions},
          ${bot.proactive ? 1 : 0}, ${wakes}, ${bot.threadId}, ${bot.projectId}, ${model},
          ${bot.createdAt}, ${bot.updatedAt}, ${bot.handle ?? null}, ${bot.color ?? "blue"},
          ${bot.allowTeammateMentions === true ? 1 : 0}, ${bot.externalProvider ?? null},
          ${bot.avatarSeed ?? null}
        )
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name, icon = excluded.icon, instructions = excluded.instructions,
          proactive = excluded.proactive, wakes = excluded.wakes,
          thread_id = excluded.thread_id, project_id = excluded.project_id,
          model_selection = excluded.model_selection, updated_at = excluded.updated_at,
          handle = excluded.handle, color = excluded.color,
          allow_teammate_mentions = excluded.allow_teammate_mentions,
          external_provider = excluded.external_provider,
          avatar_seed = excluded.avatar_seed`;
    },
    (effect) => Effect.mapError(effect, fail),
  );

  const deleteBot: AlwaysOnStore["Service"]["deleteBot"] = (id) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM always_on_card_patterns WHERE bot_id = ${id}`;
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

  const insertWorkflowCards: AlwaysOnStore["Service"]["insertWorkflowCards"] = (items) =>
    Effect.forEach(items, insertCard, { discard: true }).pipe(
      sql.withTransaction,
      Effect.mapError(fail),
    );

  const workflowHistory: AlwaysOnStore["Service"]["workflowHistory"] = (botId, sinceMs, keys) =>
    sql<{ readonly dedupe_key: string; readonly created_at_ms: number }>`
      SELECT dedupe_key, created_at_ms FROM always_on_feed WHERE bot_id = ${botId} AND (
        ${sql.in("dedupe_key", keys)} OR
        (created_at_ms >= ${sinceMs} AND (
          dedupe_key LIKE ${WORKFLOW_CARD_PREFIX + "%"} OR
          dedupe_key LIKE ${WEEKLY_WORKFLOW_CARD_PREFIX + "%"}
        ))
      )`.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({ key: row.dedupe_key, createdAtMs: row.created_at_ms })),
      ),
      Effect.mapError(fail),
    );

  const recentCards: AlwaysOnStore["Service"]["recentCards"] = (nowMs) =>
    sql<{ readonly created_at_ms: number; readonly dedupe_key: string | null }>`
      SELECT created_at_ms, dedupe_key FROM always_on_feed WHERE created_at_ms > ${nowMs - WEEK_MS}
      AND (dedupe_key IS NULL OR (dedupe_key NOT LIKE ${WORKFLOW_CARD_PREFIX + "%"}
        AND dedupe_key NOT LIKE ${WEEKLY_WORKFLOW_CARD_PREFIX + "%"}))`.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({ createdAtMs: row.created_at_ms, dedupeKey: row.dedupe_key })),
      ),
      Effect.mapError(fail),
    );

  const getPattern = (key: string) =>
    sql<PatternRow>`SELECT * FROM always_on_card_patterns WHERE key = ${key}`.pipe(
      Effect.map(([row]) => row),
    );

  const canOffer = (item: AlwaysOnFeedItem, pattern: PatternRow | undefined) =>
    pattern !== undefined &&
    item.status === "delivered" &&
    pattern.last_accepted_id === item.id &&
    canGraduateAlwaysOnPattern(pattern.accept_count, pattern.graduated === 1) &&
    alwaysOnRepeatableAction(item.card, pattern.action_label) === item.acceptedActionIndex &&
    item.acceptedActionIndex !== undefined;

  const listFeed: AlwaysOnStore["Service"]["listFeed"] = Effect.fn("AlwaysOnStore.listFeed")(
    function* (limit) {
      const rows = yield* sql<FeedRow>`SELECT * FROM always_on_feed WHERE status != 'dismissed'
        ORDER BY created_at_ms DESC LIMIT ${limit}`;
      const acceptedIds = rows
        .filter((row) => row.accepted_action_index !== null)
        .map((row) => row.id);
      const patterns =
        acceptedIds.length === 0
          ? []
          : yield* sql<PatternRow>`SELECT * FROM always_on_card_patterns
            WHERE accept_count >= 3 AND graduated = 0 AND ${sql.in("last_accepted_id", acceptedIds)}`;
      const byItem = new Map(patterns.map((pattern) => [pattern.last_accepted_id, pattern]));
      return yield* Effect.forEach(rows, (row) =>
        decodeFeedRow(row).pipe(
          Effect.map((item): AlwaysOnFeedItem => {
            const candidate = byItem.get(item.id);
            if (candidate !== undefined && canOffer(item, candidate)) {
              return {
                ...item,
                pattern: { key: candidate.key, label: candidate.label },
                canGraduateToAutonomous: true,
              };
            }
            return item.autoHandled
              ? { ...item, pattern: alwaysOnCardPattern(item.botId, item.card) }
              : item;
          }),
        ),
      );
    },
    Effect.mapError(fail),
  );

  const getFeedItem: AlwaysOnStore["Service"]["getFeedItem"] = (scope) =>
    sql<FeedRow>`SELECT * FROM always_on_feed WHERE ${scopeWhere(scope)}`.pipe(
      Effect.flatMap(([row]) => (row === undefined ? Effect.succeed(null) : decodeFeedRow(row))),
      Effect.mapError(fail),
    );

  const autoHandlePatterns = sql<AlwaysOnCardPattern>`SELECT key, label
    FROM always_on_card_patterns WHERE graduated = 1 ORDER BY label, key`.pipe(
    Effect.mapError(fail),
  );

  const autonomousAction: AlwaysOnStore["Service"]["autonomousAction"] = Effect.fn(
    "AlwaysOnStore.autonomousAction",
  )(function* (botId, card) {
    const pattern = yield* getPattern(alwaysOnCardPattern(botId, card).key);
    if (pattern?.graduated === 1) return alwaysOnRepeatableAction(card, pattern.action_label);
  }, Effect.mapError(fail));

  const acceptCard: AlwaysOnStore["Service"]["acceptCard"] = Effect.fn("AlwaysOnStore.acceptCard")(
    function* (item, index, nowIso, autonomous) {
      const action = item.card.actions?.[index];
      if (action === undefined) return 0;
      const changed = yield* sql<{ readonly id: string }>`UPDATE always_on_feed
        SET accepted_action_index = ${index}, auto_handled = ${autonomous ? 1 : 0},
            read_at = COALESCE(read_at, ${nowIso}), status = 'delivered',
            release_at = NULL, release_at_ms = NULL
        WHERE id = ${item.id} AND status != 'dismissed' AND accepted_action_index IS NULL
        RETURNING id`;
      if (changed.length > 0 && !autonomous && !isWorkflowSuggestion(item.card.dedupeKey)) {
        const pattern = alwaysOnCardPattern(item.botId, item.card);
        yield* sql`INSERT INTO always_on_card_patterns
          (key, bot_id, label, action_label, accept_count, last_accepted_id)
          VALUES (${pattern.key}, ${item.botId}, ${`${action.label} · ${pattern.label}`},
            ${action.label}, 1, ${item.id})
          ON CONFLICT(key) DO UPDATE SET
            label = excluded.label,
            action_label = excluded.action_label,
            accept_count = CASE WHEN action_label = excluded.action_label THEN accept_count + 1 ELSE 1 END,
            last_accepted_id = excluded.last_accepted_id
          WHERE graduated = 0`;
      }
      return changed.length;
    },
    sql.withTransaction,
    Effect.mapError(fail),
  );

  const changePattern: AlwaysOnStore["Service"]["changePattern"] = Effect.fn(
    "AlwaysOnStore.changePattern",
  )(
    function* (item, action) {
      const { key } = alwaysOnCardPattern(item.botId, item.card);
      const row = yield* getPattern(key);
      if (!canOffer(item, row)) return 0;
      yield* action === "graduate"
        ? sql`UPDATE always_on_card_patterns SET graduated = 1 WHERE key = ${key}`
        : sql`UPDATE always_on_card_patterns SET accept_count = 0, last_accepted_id = NULL WHERE key = ${key}`;
      return 1;
    },
    sql.withTransaction,
    Effect.mapError(fail),
  );

  const revokePattern: AlwaysOnStore["Service"]["revokePattern"] = (key) =>
    sql<{ readonly key: string }>`UPDATE always_on_card_patterns
      SET graduated = 0, accept_count = 0, last_accepted_id = NULL
      WHERE key = ${key} AND graduated = 1 RETURNING key`.pipe(
      Effect.map((rows) => rows.length),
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

  const dismiss: AlwaysOnStore["Service"]["dismiss"] = Effect.fn("AlwaysOnStore.dismiss")(
    function* (scope, nowIso) {
      const rows = yield* sql<FeedRow>`UPDATE always_on_feed
        SET status = 'dismissed', read_at = COALESCE(read_at, ${nowIso})
        WHERE ${scopeWhere(scope)} RETURNING *`;
      const keys = new Set<string>();
      for (const row of rows) {
        if (row.auto_handled === 1) continue;
        const item = yield* decodeFeedRow(row);
        keys.add(alwaysOnCardPattern(item.botId, item.card).key);
      }
      if (keys.size > 0) {
        yield* sql`UPDATE always_on_card_patterns
          SET accept_count = 0, last_accepted_id = NULL WHERE ${sql.in("key", [...keys])}`;
      }
      return rows.length;
    },
    sql.withTransaction,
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
        WHERE thread_id = ${threadId} AND status IN ('delivered', 'held') AND auto_handled = 0
        AND (dedupe_key IS NULL OR (dedupe_key NOT LIKE ${WORKFLOW_CARD_PREFIX + "%"}
          AND dedupe_key NOT LIKE ${WEEKLY_WORKFLOW_CARD_PREFIX + "%"}))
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
    insertWorkflowCards,
    workflowHistory,
    recentCards,
    listFeed,
    getFeedItem,
    acceptCard,
    changePattern,
    revokePattern,
    autonomousAction,
    autoHandlePatterns,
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
