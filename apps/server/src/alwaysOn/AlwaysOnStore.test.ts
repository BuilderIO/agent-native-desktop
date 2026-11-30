import { assert, it } from "@effect/vitest";
import {
  ALWAYS_ON_DEFAULT_BOT_ID,
  AlwaysOnFeedItemId,
  type AlwaysOnBot,
  type ProactiveCard,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { gateAlwaysOnAlert } from "@t3tools/shared/alwaysOnPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { AlwaysOnStore, layer, type NewFeedItem } from "./AlwaysOnStore.ts";
import { defaultAgentBot } from "./defaults.ts";

const NOW = Date.parse("2026-11-30T15:00:00Z");
const THREAD = ThreadId.make("always-on-assistant");

const card = (overrides: Partial<ProactiveCard> = {}): ProactiveCard => ({
  kind: "calendar_glance",
  title: "Busy afternoon",
  summary: "Five meetings between 1 and 5.",
  urgency: "normal",
  ...overrides,
});

const item = (id: string, overrides: Partial<NewFeedItem> = {}): NewFeedItem => ({
  id: AlwaysOnFeedItemId.make(id),
  botId: ALWAYS_ON_DEFAULT_BOT_ID,
  threadId: THREAD,
  card: card(),
  status: "delivered",
  createdAtMs: NOW,
  releaseAtMs: null,
  ...overrides,
});

const testLayer = layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const withBot = (overrides: Partial<AlwaysOnBot> = {}) =>
  Effect.gen(function* () {
    const store = yield* AlwaysOnStore;
    yield* store.saveBot({
      ...defaultAgentBot("2026-11-30T00:00:00.000Z"),
      threadId: THREAD,
      projectId: ProjectId.make("project:scratch"),
      ...overrides,
    });
    return store;
  });

it.effect("round-trips a bot with its wakes and finds it by thread", () =>
  Effect.gen(function* () {
    const store = yield* withBot();
    const [bot] = yield* store.listBots;
    assert.strictEqual(bot?.id, ALWAYS_ON_DEFAULT_BOT_ID);
    assert.strictEqual(bot?.isDefault, true);
    assert.deepStrictEqual(
      bot?.wakes.map((wake) => wake.id),
      [
        "weekday-brief",
        "inbox-watch-midday",
        "inbox-watch-afternoon",
        "slack-channel-watch",
        "welcome",
        "first-findings",
      ],
    );
    assert.strictEqual((yield* store.botForThread(THREAD))?.id, ALWAYS_ON_DEFAULT_BOT_ID);
    assert.isNull(yield* store.botForThread(ThreadId.make("other")));
  }).pipe(Effect.provide(testLayer)),
);

it.effect("saving a bot again updates it without touching its creation time", () =>
  Effect.gen(function* () {
    const store = yield* withBot();
    yield* store.saveBot({
      ...defaultAgentBot("2027-01-01T00:00:00.000Z"),
      name: "Renamed",
      threadId: THREAD,
    });
    const bots = yield* store.listBots;
    assert.strictEqual(bots.length, 1);
    assert.strictEqual(bots[0]?.name, "Renamed");
    assert.strictEqual(bots[0]?.createdAt, "2026-11-30T00:00:00.000Z");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("lists the feed newest first and counts unread until read or dismissed", () =>
  Effect.gen(function* () {
    const store = yield* withBot();
    yield* store.insertCard(item("a", { createdAtMs: NOW - 2000 }));
    yield* store.insertCard(item("b", { createdAtMs: NOW - 1000 }));
    yield* store.insertCard(item("c", { createdAtMs: NOW }));
    assert.deepStrictEqual(
      (yield* store.listFeed(10)).map((entry) => entry.id),
      ["c", "b", "a"],
    );
    assert.strictEqual(yield* store.unreadCount, 3);

    const at = "2026-11-30T15:05:00.000Z";
    assert.strictEqual(yield* store.markRead({ itemId: AlwaysOnFeedItemId.make("a") }, at), 1);
    assert.strictEqual(yield* store.markRead({ itemId: AlwaysOnFeedItemId.make("a") }, at), 0);
    assert.strictEqual(yield* store.unreadCount, 2);

    assert.strictEqual(yield* store.dismiss({ itemId: AlwaysOnFeedItemId.make("b") }, at), 1);
    assert.deepStrictEqual(
      (yield* store.listFeed(10)).map((entry) => entry.id),
      ["c", "a"],
    );
    assert.strictEqual(yield* store.unreadCount, 1);
    assert.strictEqual(yield* store.markRead({ botId: ALWAYS_ON_DEFAULT_BOT_ID }, at), 1);
    assert.strictEqual(yield* store.unreadCount, 0);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("counts dismissed cards toward pacing and keeps only the last week", () =>
  Effect.gen(function* () {
    const store = yield* withBot();
    yield* store.insertCard(item("recent", { card: card({ dedupeKey: "busy" }) }));
    yield* store.insertCard(item("older", { createdAtMs: NOW - 25 * 3_600_000 }));
    yield* store.insertCard(item("old", { createdAtMs: NOW - 8 * 24 * 3_600_000 }));
    yield* store.dismiss({ itemId: AlwaysOnFeedItemId.make("recent") }, "2026-11-30T15:01:00.000Z");
    const recent = yield* store.recentCards(NOW + 1000);
    assert.deepStrictEqual(
      recent.toSorted((x, y) => y.createdAtMs - x.createdAtMs),
      [
        { createdAtMs: NOW, dedupeKey: "busy" },
        { createdAtMs: NOW - 25 * 3_600_000, dedupeKey: null },
      ],
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("holds a card until its release, then releases it once", () =>
  Effect.gen(function* () {
    const store = yield* withBot();
    const releaseAtMs = NOW + 3_600_000;
    yield* store.insertCard(item("night", { status: "held", releaseAtMs }));
    assert.strictEqual(yield* store.nextHeldReleaseMs, releaseAtMs);
    assert.deepStrictEqual(yield* store.heldDue(releaseAtMs - 1), []);
    const due = yield* store.heldDue(releaseAtMs);
    assert.deepStrictEqual(
      due.map((entry) => entry.id),
      ["night"],
    );
    yield* store.releaseHeld(due.map((entry) => entry.id));
    assert.deepStrictEqual(yield* store.heldDue(releaseAtMs + 1000), []);
    assert.isNull(yield* store.nextHeldReleaseMs);
    assert.strictEqual((yield* store.listFeed(1))[0]?.status, "delivered");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("feeds the alert gate only for a bot's own thread and never with dismissed cards", () =>
  Effect.gen(function* () {
    const store = yield* withBot();
    yield* store.insertCard(item("shown"));
    yield* store.insertCard(item("night", { status: "held", releaseAtMs: NOW + 1000 }));
    yield* store.insertCard(item("gone"));
    yield* store.dismiss({ itemId: AlwaysOnFeedItemId.make("gone") }, "2026-11-30T15:01:00.000Z");

    assert.isNull(yield* store.alertCardsForThread(ThreadId.make("an-ordinary-thread")));
    const cards = yield* store.alertCardsForThread(THREAD);
    assert.strictEqual(cards?.length, 2);

    const completed = { phase: "completed", headline: "Assistant finished" };
    assert.strictEqual(
      gateAlwaysOnAlert({
        state: completed,
        runStartedAtMs: NOW - 1000,
        nowMs: NOW + 100,
        cards: cards ?? [],
      })?.headline,
      "Busy afternoon",
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("deleting a bot removes its feed", () =>
  Effect.gen(function* () {
    const store = yield* withBot();
    yield* store.insertCard(item("a"));
    yield* store.deleteBot(ALWAYS_ON_DEFAULT_BOT_ID);
    assert.deepStrictEqual(yield* store.listBots, []);
    assert.deepStrictEqual(yield* store.listFeed(10), []);
  }).pipe(Effect.provide(testLayer)),
);
