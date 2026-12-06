import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ALWAYS_ON_DEFAULT_BOT_ID,
  AlwaysOnFeedItemId,
  DEFAULT_SERVER_SETTINGS,
  type ProactiveCard,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { AlwaysOnService, layer } from "./AlwaysOnService.ts";
import { AlwaysOnStore, layer as storeLayer } from "./AlwaysOnStore.ts";
import { defaultAgentBot } from "./defaults.ts";

const THREAD = ThreadId.make("always-on-assistant");
const shell = liveThreadShell(THREAD);
const NOW = Date.parse("2026-11-30T15:00:00.000Z");
const card = (prompt: string): ProactiveCard => ({
  kind: "calendar_glance",
  title: "Prepare your next meeting",
  summary: "",
  urgency: "normal",
  app: { appId: "calendar", path: "/?calendarId=work" },
  actions: [{ label: "Prepare agenda", prompt }],
});

it.effect(
  "queues only accepted or explicitly graduated card actions and stops after revocation",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const sends = yield* Ref.make<ReadonlyArray<ThreadManagement.ThreadManagementSendInput>>([]);
      const settings = yield* Ref.make({ ...DEFAULT_SERVER_SETTINGS, alwaysOnAgentEnabled: false });
      const dependencies = Layer.mergeAll(
        storeLayer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-card-actions-" }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Ref.get(settings),
          streamChanges: Stream.empty,
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(shell),
          sendToThread: (input) =>
            Ref.update(sends, (all) => [...all, input]).pipe(Effect.as({} as never)),
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ streamChanges: Stream.empty }),
        Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({}),
        Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
      );

      yield* Effect.gen(function* () {
        const store = yield* AlwaysOnStore;
        const alwaysOn = yield* AlwaysOnService;
        const at = DateTime.formatIso(DateTime.makeUnsafe(NOW));
        yield* store.saveBot({
          ...defaultAgentBot(at),
          proactive: true,
          threadId: THREAD,
          projectId: shell.projectId,
        });

        for (const ordinal of [1, 2, 3]) {
          const itemId = AlwaysOnFeedItemId.make(`card-${ordinal}`);
          yield* store.insertCard({
            id: itemId,
            botId: ALWAYS_ON_DEFAULT_BOT_ID,
            threadId: THREAD,
            card: card(`Prepare agenda ${ordinal}`),
            status: "delivered",
            createdAtMs: NOW - (10 + (3 - ordinal)) * 86_400_000,
            releaseAtMs: null,
          });
          const accept = alwaysOn.feedAction({ action: "accept", itemId, actionIndex: 0 });
          const responses = yield* Effect.all([accept, accept], { concurrency: 2 });
          assert.strictEqual(responses[0].changed + responses[1].changed, 1);
        }
        const initial = yield* alwaysOn.state;
        assert.lengthOf(yield* Ref.get(sends), 3);
        assert.deepStrictEqual(initial.autoHandlePatterns, []);
        const eligible = initial.feed.find((item) => item.canGraduateToAutonomous)!;
        assert.strictEqual(eligible.id, "card-3");
        assert.strictEqual(
          (yield* alwaysOn.feedAction({ action: "graduate", itemId: eligible.id })).changed,
          1,
        );
        const [rule] = (yield* alwaysOn.state).autoHandlePatterns ?? [];

        yield* Ref.update(settings, (current) => ({
          ...current,
          alwaysOnAgentEnabled: true,
          alwaysOnProactiveEnabled: true,
          alwaysOnAppCardsEnabled: true,
          alwaysOn: {
            ...current.alwaysOn,
            quietHours: { ...current.alwaysOn.quietHours, enabled: false },
          },
        }));
        const handled = yield* alwaysOn.shareCard({
          threadId: THREAD,
          card: card("Prepare Friday's agenda"),
        });
        assert.strictEqual(handled.status, "delivered");
        const receipt = (yield* alwaysOn.state).feed.find((item) => item.autoHandled);
        assert.strictEqual(receipt?.card.actions?.[0]?.prompt, "Prepare Friday's agenda");
        assert.strictEqual(receipt?.pattern?.key, rule?.key);
        const dispatched = yield* Ref.get(sends);
        assert.lengthOf(dispatched, 4);
        assert.include(dispatched.at(-1), {
          mode: "queue",
          createdBy: "system",
          text: "Prepare Friday's agenda",
        });

        yield* alwaysOn.feedAction({ action: "revoke", patternKey: rule!.key });
        yield* TestClock.setTime(NOW + 3_600_000);
        const shared = yield* alwaysOn.shareCard({
          threadId: THREAD,
          card: card("Prepare Monday's agenda"),
        });
        assert.strictEqual(shared.status, "delivered");
        assert.lengthOf(yield* Ref.get(sends), 4);
        assert.deepStrictEqual((yield* alwaysOn.state).autoHandlePatterns, []);
      }).pipe(
        Effect.provide(
          layer.pipe(
            Layer.provideMerge(dependencies),
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );
    }),
);

it.effect("stores assistant registrations and routes each accepted mention once", () =>
  Effect.gen(function* () {
    const sends = yield* Ref.make<ReadonlyArray<ThreadManagement.ThreadManagementSendInput>>([]);
    const dependencies = Layer.mergeAll(
      storeLayer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-connections-" }),
      Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        streamChanges: Stream.empty,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(shell),
        hasReceipt: (id) =>
          Ref.get(sends).pipe(Effect.map((all) => all.some((send) => send.commandId === id))),
        sendToThread: (input) =>
          Ref.update(sends, (all) => [...all, input]).pipe(Effect.as({} as never)),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({ streamChanges: Stream.empty }),
      Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({}),
      Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
    );
    yield* Effect.gen(function* () {
      const store = yield* AlwaysOnStore;
      const assistants = yield* AlwaysOnService;
      const input = {
        name: "Stévie",
        icon: "bot",
        color: "violet",
        instructions: "Summarize the request.",
        proactive: false,
        wakes: [],
      } as const;
      const [bot, other] = yield* Effect.all(
        [assistants.upsertBot({ ...input, connectApp: "slack" }), assistants.upsertBot(input)],
        { concurrency: 2 },
      );
      assert.sameMembers([bot.handle, other.handle], ["stevie", "stevie-2"]);
      assert.isFalse(bot.allowTeammateMentions);
      assert.isFalse(other.allowTeammateMentions);
      assert.deepEqual(bot.connectedApps, ["slack"]);
      assert.strictEqual((yield* store.getBot(bot.id))?.color, "violet");

      const threadId = ThreadId.make("always-on-" + bot.id);
      yield* store.bindBotThread({ id: bot.id, threadId, projectId: shell.projectId });
      const duplicate = yield* Effect.flip(
        assistants.upsertBot({ ...input, id: bot.id, handle: other.handle! }),
      );
      assert.strictEqual(duplicate.code, "refused");
      const edited = yield* assistants.upsertBot({
        ...input,
        id: bot.id,
        name: "Stevie Renamed",
        handle: "stevie-renamed",
      });
      assert.strictEqual(edited.handle, "stevie-renamed");
      assert.isFalse(edited.allowTeammateMentions);
      const mention = {
        app: "slack",
        handle: edited.handle!,
        deliveryId: "message-1",
        sender: "Jamie",
        text: "@stevie-renamed Can you summarize this?",
      } as const;
      assert.strictEqual((yield* Effect.flip(assistants.receiveMention(mention))).code, "notFound");
      const ownerMention = { ...mention, senderIsOwner: true };
      assert.strictEqual(yield* assistants.receiveMention(ownerMention), threadId);
      const shared = yield* assistants.configureBotConnection({
        id: bot.id,
        allowTeammateMentions: true,
        connection: { app: "mail", connected: true },
      });
      assert.isTrue(shared.allowTeammateMentions);
      const notConnected = yield* Effect.flip(
        assistants.receiveMention({ ...mention, app: "notion" }),
      );
      assert.strictEqual(notConnected.code, "notFound");
      const teammateMail = yield* Effect.flip(
        assistants.receiveMention({ ...mention, app: "mail" }),
      );
      assert.strictEqual(teammateMail.code, "notFound");

      const teammate = { ...mention, deliveryId: "message-2" };
      const results = yield* Effect.all(
        [assistants.receiveMention(teammate), assistants.receiveMention(teammate)],
        { concurrency: 2 },
      );
      assert.deepEqual(results, [threadId, threadId]);
      const sent = yield* Ref.get(sends);
      assert.lengthOf(sent, 2);
      assert.include(sent[0], { threadId, createdBy: "system", mode: "queue" });
      assert.include(sent[0]?.text, mention.text);
      assert.include(sent[0]?.text, input.instructions);

      const disabled = yield* assistants.configureBotConnection({
        id: bot.id,
        allowTeammateMentions: false,
      });
      assert.isFalse(disabled.allowTeammateMentions);
      assert.strictEqual((yield* Effect.flip(assistants.receiveMention(mention))).code, "notFound");
      const disconnected = yield* assistants.configureBotConnection({
        id: bot.id,
        allowTeammateMentions: true,
        connection: { app: "slack", connected: false },
      });
      assert.deepEqual(disconnected.connectedApps, ["mail"]);
      assert.strictEqual(
        (yield* Effect.flip(assistants.receiveMention(ownerMention))).code,
        "notFound",
      );
      assert.strictEqual((yield* Effect.flip(assistants.receiveMention(mention))).code, "notFound");
      yield* assistants.deleteBot(bot.id);
      assert.isNull(yield* store.getBot(bot.id));
      assert.lengthOf(yield* Ref.get(sends), 2);
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provideMerge(dependencies),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  }),
);
