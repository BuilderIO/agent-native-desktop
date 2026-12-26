import { assert, it } from "@effect/vitest";
import {
  ALWAYS_ON_DEFAULT_BOT_ID,
  AlwaysOnFeedItemId,
  type AlwaysOnBot,
  type ProactiveCard,
} from "@t3tools/contracts/alwaysOn";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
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
        "workflow-discovery",
        "weekly-workflow-discovery",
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

const repeatCard = (calendar = "work", prompt = "Draft a new agenda") =>
  card({
    app: { appId: "calendar", path: `/?calendarId=${calendar}&eventId=42` },
    actions: [{ label: "Draft agenda", prompt }],
  });

it.effect("offers graduation after three accepts and clears the streak on dismiss or not now", () =>
  Effect.gen(function* () {
    const store = yield* withBot();
    const accept = (id: string) =>
      Effect.gen(function* () {
        const next = item(id, { card: repeatCard() });
        yield* store.insertCard(next);
        assert.strictEqual(yield* store.acceptCard(next, 0, "2026-11-30T15:05:00.000Z", false), 1);
        assert.strictEqual(yield* store.acceptCard(next, 0, "2026-11-30T15:05:00.000Z", false), 0);
        return (yield* store.listFeed(20)).find((entry) => entry.id === id)!;
      });

    assert.isUndefined((yield* accept("one")).canGraduateToAutonomous);
    const two = yield* accept("two");
    assert.isUndefined(two.canGraduateToAutonomous);
    assert.strictEqual(yield* store.changePattern(two, "graduate"), 0);
    const three = yield* accept("three");
    assert.isTrue(three.canGraduateToAutonomous);
    assert.strictEqual(yield* store.changePattern(three, "decline"), 1);
    assert.isUndefined(
      (yield* store.listFeed(20)).find((entry) => entry.id === three.id)?.canGraduateToAutonomous,
    );
    assert.isUndefined((yield* accept("four")).canGraduateToAutonomous);
    assert.isUndefined((yield* accept("five")).canGraduateToAutonomous);
    const six = yield* accept("six");
    assert.isTrue(six.canGraduateToAutonomous);

    yield* store.insertCard(item("dismissed", { card: repeatCard() }));
    yield* store.dismiss(
      { itemId: AlwaysOnFeedItemId.make("dismissed") },
      "2026-11-30T15:06:00.000Z",
    );
    assert.strictEqual(yield* store.changePattern(six, "graduate"), 0);
    assert.isUndefined((yield* accept("seven")).canGraduateToAutonomous);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "persists explicit opt-in, matches the same action and target, and revokes to ask first",
  () =>
    Effect.gen(function* () {
      const store = yield* withBot();
      for (const id of ["one", "two", "three"]) {
        const next = item(id, { card: repeatCard() });
        yield* store.insertCard(next);
        yield* store.acceptCard(next, 0, "2026-11-30T15:05:00.000Z", false);
      }
      assert.deepStrictEqual(yield* store.autoHandlePatterns, []);
      assert.isUndefined(yield* store.autonomousAction(ALWAYS_ON_DEFAULT_BOT_ID, repeatCard()));
      const eligible = (yield* store.listFeed(20)).find((entry) => entry.canGraduateToAutonomous)!;
      assert.strictEqual(yield* store.changePattern(eligible, "graduate"), 1);
      const [rule] = yield* store.autoHandlePatterns;
      assert.deepStrictEqual(rule, {
        key: eligible.pattern?.key,
        label: "Draft agenda · calendar · work",
      });
      assert.isFalse((yield* store.listFeed(20)).some((entry) => entry.canGraduateToAutonomous));
      assert.isUndefined(
        yield* store.autonomousAction(ALWAYS_ON_DEFAULT_BOT_ID, repeatCard("personal")),
      );
      assert.isUndefined(
        yield* store.autonomousAction(ALWAYS_ON_DEFAULT_BOT_ID, {
          ...repeatCard(),
          actions: [{ label: "Send agenda", prompt: "Send the agenda" }],
        }),
      );

      const incoming = item("auto", {
        card: repeatCard("work", "Draft the agenda for Friday"),
        status: "held",
        releaseAtMs: NOW + 3_600_000,
      });
      const index = yield* store.autonomousAction(ALWAYS_ON_DEFAULT_BOT_ID, incoming.card);
      assert.strictEqual(index, 0);
      yield* store.insertCard(incoming);
      yield* store.acceptCard(incoming, index!, "2026-11-30T15:06:00.000Z", true);
      const receipt = (yield* store.listFeed(20)).find((entry) => entry.id === incoming.id);
      assert.isTrue(receipt?.autoHandled);
      assert.strictEqual(receipt?.status, "delivered");
      assert.isNotNull(receipt?.readAt);
      assert.isNull(yield* store.nextHeldReleaseMs);
      assert.strictEqual((yield* store.alertCardsForThread(THREAD))?.length, 3);

      assert.strictEqual(yield* store.revokePattern(rule!.key), 1);
      assert.deepStrictEqual(yield* store.autoHandlePatterns, []);
      assert.isUndefined(yield* store.autonomousAction(ALWAYS_ON_DEFAULT_BOT_ID, repeatCard()));
    }).pipe(Effect.provide(testLayer)),
);
