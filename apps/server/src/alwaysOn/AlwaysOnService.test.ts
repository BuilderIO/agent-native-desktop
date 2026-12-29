import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ALWAYS_ON_DEFAULT_BOT_ID,
  AlwaysOnFeedItemId,
  type ProactiveCard,
} from "@t3tools/contracts/alwaysOn";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ServerProvider } from "@t3tools/contracts/server";
import { TextGenerationError } from "@t3tools/contracts/git";
import { type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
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

it.effect("creates the default assistant when enabled and applies its default mode once", () =>
  Effect.gen(function* () {
    const mode = yield* Ref.make<RuntimeMode>("full-access");
    const receipts = new Map<string, "accepted" | "rejected">();
    let busy = true;
    const settings = yield* Ref.make(DEFAULT_SERVER_SETTINGS);
    const enabled = yield* Deferred.make<typeof DEFAULT_SERVER_SETTINGS>();
    const dependencies = Layer.mergeAll(
      storeLayer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-assistant-opt-in-" }),
      Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Ref.get(settings),
        streamChanges: Stream.fromEffect(Deferred.await(enabled)),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () =>
          Ref.get(mode).pipe(Effect.map((runtimeMode) => ({ ...shell, runtimeMode }))),
        receiptStatus: (id) => Effect.sync(() => receipts.get(id) ?? null),
        dispatch: (command) =>
          Effect.gen(function* () {
            if (command.type !== "thread.runtime-mode.set") return yield* Effect.die(command.type);
            if (busy || receipts.get(command.commandId) === "rejected") {
              receipts.set(command.commandId, "rejected");
              return yield* new Orchestrator.OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
              });
            }
            receipts.set(command.commandId, "accepted");
            yield* Ref.set(mode, command.runtimeMode);
            return {} as never;
          }),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/unused",
        ensureScratchProject: Effect.fail(
          new ManagedProjectFolders.ScratchUnavailableError({ baseDir: "/unused" }),
        ),
      }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({ streamChanges: Stream.empty }),
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
      Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({}),
      Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
    );
    yield* Effect.gen(function* () {
      const assistant = yield* AlwaysOnService;
      assert.lengthOf((yield* assistant.state).bots, 0);
      const next = yield* Ref.updateAndGet(settings, (current) => ({
        ...current,
        alwaysOnAgentEnabled: true,
      }));
      yield* Deferred.succeed(enabled, next);
      const state = yield* assistant.subscribe.pipe(
        Stream.filter(({ bots }) => bots.length > 0),
        Stream.runHead,
      );
      assert.strictEqual(
        state._tag === "Some" ? state.value.bots[0]?.id : null,
        ALWAYS_ON_DEFAULT_BOT_ID,
      );

      const store = yield* AlwaysOnStore;
      yield* store.saveBot({
        ...defaultAgentBot(DateTime.formatIso(DateTime.makeUnsafe(NOW))),
        wakes: [],
        threadId: THREAD,
        projectId: shell.projectId,
      });
      yield* assistant.ensureBot(ALWAYS_ON_DEFAULT_BOT_ID);
      assert.strictEqual(yield* Ref.get(mode), "full-access");
      busy = false;
      yield* assistant.ensureBot(ALWAYS_ON_DEFAULT_BOT_ID);
      assert.strictEqual(yield* Ref.get(mode), "auto");
      yield* Ref.set(mode, "full-access");
      yield* assistant.ensureBot(ALWAYS_ON_DEFAULT_BOT_ID);
      assert.strictEqual(yield* Ref.get(mode), "full-access");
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
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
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

        if (shared.status !== "delivered") return;
        const notes =
          "First line\n\nSecond line\n## Preferences\n- Keep this\n- Dismissed a concern";
        const tasks = "## Tasks\n- Follow up Friday\n- Check the release\n";
        const dismissal = "- Dismissed calendar_glance: ";
        yield* alwaysOn.manageMemory({
          threadId: THREAD,
          target: "memory",
          action: "update",
          text: [
            notes,
            ...["Old", "Monday", "Tuesday", "Wednesday", "Prepare your next meeting"].map(
              (day) => dismissal + day,
            ),
            tasks,
          ].join("\n"),
        });
        yield* alwaysOn.feedAction({ action: "dismiss", itemId: shared.itemId });
        const memory = yield* alwaysOn.memoryRead;
        assert.strictEqual(memory.state, "available");
        if (memory.state === "available") {
          assert.strictEqual(
            memory.documents.find((doc) => doc.target === "memory")?.text,
            [
              notes,
              ...["Monday", "Tuesday", "Wednesday", "Prepare your next meeting"].map(
                (day) => dismissal + day,
              ),
              tasks,
            ].join("\n"),
          );
        }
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

it.effect("uses approval-required assistant chats scoped to each app discussion", () =>
  Effect.gen(function* () {
    const sends = yield* Ref.make<ReadonlyArray<ThreadManagement.ThreadManagementSendInput>>([]);
    const launches = yield* Ref.make<
      ReadonlyArray<Parameters<ThreadLaunch.ThreadLaunchService["Service"]["launch"]>[0]>
    >([]);
    const dependencies = Layer.mergeAll(
      storeLayer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-assistant-discussion-" }),
      Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, alwaysOnAgentEnabled: false }),
        streamChanges: Stream.empty,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Ref.get(launches).pipe(
            Effect.map((all) => {
              if (threadId === THREAD) return shell;
              const opened = all.find((launch) => launch.threadId === threadId);
              return opened
                ? {
                    ...liveThreadShell(threadId),
                    modelSelection: opened.modelSelection,
                    runtimeMode: opened.runtimeMode,
                  }
                : null;
            }),
          ),
        hasReceipt: (id) =>
          Ref.get(sends).pipe(Effect.map((all) => all.some((send) => send.commandId === id))),
        sendToThread: (input) =>
          Ref.update(sends, (all) => [...all, input]).pipe(Effect.as({} as never)),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({
        launch: (input) =>
          Ref.update(launches, (all) => [...all, input]).pipe(Effect.as({} as never)),
      }),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/unused",
        ensureScratchProject: Effect.succeed({ projectId: shell.projectId }),
      }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        streamChanges: Stream.empty,
        getProviders: Effect.succeed([
          ServerProvider.make({
            instanceId: ProviderInstanceId.make("pi"),
            driver: ProviderDriverKind.make("pi"),
            displayName: "Local",
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "unknown" },
            checkedAt: "2026-11-30T15:00:00.000Z",
            models: [{ slug: "local", name: "Local", isCustom: false, capabilities: null }],
            slashCommands: [],
            skills: [],
          }),
          ServerProvider.make({
            instanceId: ProviderInstanceId.make("codex"),
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex",
            enabled: true,
            installed: true,
            version: "0.180.0",
            status: "ready",
            auth: { status: "unknown" },
            checkedAt: "2026-11-30T15:00:00.000Z",
            models: [{ slug: "local", name: "Codex", isCustom: false, capabilities: null }],
            slashCommands: [],
            skills: [],
          }),
        ]),
      }),
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
      Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({}),
      Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
    );
    yield* Effect.gen(function* () {
      const assistants = yield* AlwaysOnService;
      const store = yield* AlwaysOnStore;
      const editor = {
        app: "pdfcraft",
        sender: "Desktop",
        senderIsOwner: true,
        source: { conversationId: "session:1:2", label: "FigCraft" },
        handle: "editor-pi",
        editorProvider: ProviderInstanceId.make("pi"),
        deliveryId: "post",
        text: "Suggest a color.",
      } as const;
      for (const invalid of [
        { ...editor, app: "figcraft" },
        { ...editor, app: "mail" },
        { ...editor, app: "code-server", senderIsOwner: false },
        { ...editor, senderIsOwner: false },
        { ...editor, handle: "editor-claude" },
        { ...editor, editorProvider: ProviderInstanceId.make("removed") },
      ])
        yield* Effect.flip(assistants.receiveMention(invalid));
      assert.lengthOf(yield* Ref.get(launches), 0);
      const discussion = yield* assistants.receiveMention(editor);
      assert.strictEqual(
        yield* assistants.receiveMention({ ...editor, deliveryId: "reply", text: "Another?" }),
        discussion,
      );
      assert.notStrictEqual(
        yield* assistants.receiveMention({ ...editor, app: "photocraft" }),
        discussion,
      );
      const code = yield* assistants.receiveMention({
        ...editor,
        app: "code-server",
        source: { conversationId: "code-server:atlas", label: "VS Code (OSS)" },
        text: "Review this selection in route.ts:24",
      });
      assert.notStrictEqual(code, discussion);
      // Only a PostHog chart mention's chat carries the app in its id, which scopes the chart tool.
      const chart = yield* assistants.receiveMention({ ...editor, app: "posthog" });
      assert.match(chart, /^assistant-discussion-posthog-[0-9a-f]{64}$/);
      assert.notMatch(discussion, /^assistant-discussion-canvas-/);
      assert.strictEqual(
        yield* assistants.receiveMention({ ...editor, app: "posthog", deliveryId: "again" }),
        chart,
      );
      // A messaging client's private panel never gets an agent chat, whatever it sends.
      yield* Effect.flip(
        assistants.receiveMention({
          ...editor,
          app: "skyline",
          source: { conversationId: "session:private", label: "Private Claude" },
          deliveryId: "private-1",
          text: "Draft a polite no.",
        }),
      );
      assert.lengthOf((yield* assistants.state).bots, 0);
      assert.lengthOf(yield* Ref.get(launches), 4);
      for (const launch of yield* Ref.get(launches)) {
        assert.strictEqual(launch.runtimeMode, "approval-required");
        assert.deepEqual(launch.modelSelection, {
          instanceId: editor.editorProvider,
          model: "local",
        });
      }
      assert.lengthOf(yield* Ref.get(sends), 6);
      const pin = {
        ...editor,
        app: "figcraft",
        handle: "editor-codex",
        editorProvider: ProviderInstanceId.make("codex"),
      };
      const isolated = yield* assistants.receiveMention(pin);
      assert.match(isolated, /^assistant-discussion-canvas-read-[0-9a-f]{64}$/);
      assert.notStrictEqual(
        yield* assistants.receiveMention({ ...pin, deliveryId: "reply" }),
        isolated,
      );
      assert.notMatch(
        yield* assistants.receiveMention({ ...pin, app: "photocraft" }),
        /^assistant-discussion-canvas-/,
      );
      yield* Ref.set(launches, []);
      yield* Ref.set(sends, []);
      const bot = yield* assistants.upsertBot({
        name: "Claude",
        handle: "claude",
        icon: "bot",
        instructions: "Summarize the request.",
        proactive: false,
        wakes: [],
      });
      yield* store.bindBotThread({ id: bot.id, threadId: THREAD, projectId: shell.projectId });
      const input = {
        app: "content-2",
        handle: "claude",
        deliveryId: "comment-1",
        source: { label: "Launch feedback", conversationId: "page:discussion" },
        sender: "Desktop",
        senderIsOwner: true,
        text: "Summarize this feedback.",
      } as const;
      const threadId = yield* assistants.receiveMention(input);
      assert.notStrictEqual(threadId, THREAD);
      assert.strictEqual(yield* assistants.receiveMention(input), threadId);
      assert.strictEqual(
        yield* assistants.receiveMention({ ...input, deliveryId: "comment-2" }),
        threadId,
      );
      const slackThread = yield* assistants.receiveMention({ ...input, app: "slack-2" });
      assert.notStrictEqual(slackThread, threadId);
      assert.strictEqual(
        (yield* Effect.flip(assistants.receiveMention({ ...input, senderIsOwner: false }))).code,
        "notFound",
      );
      const opened = yield* Ref.get(launches);
      assert.lengthOf(opened, 2);
      assert.deepEqual(
        opened.map((launch) => launch.runtimeMode),
        ["approval-required", "approval-required"],
      );
      assert.strictEqual(opened[0]?.title, "Claude · Launch feedback");
      assert.lengthOf(yield* Ref.get(sends), 3);
      const tagged = yield* assistants.receiveMention({
        ...input,
        app: "figcraft",
        deliveryId: "bound",
      });
      assert.deepEqual(
        (yield* Ref.get(launches)).find((entry) => entry.threadId === tagged)?.modelSelection,
        shell.modelSelection,
      );
      assert.strictEqual((yield* store.getBot(bot.id))?.threadId, THREAD);
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(dependencies))));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("routes assistant mentions across apps according to the sharing setting", () =>
  Effect.gen(function* () {
    const sends = yield* Ref.make<ReadonlyArray<ThreadManagement.ThreadManagementSendInput>>([]);
    const dependencies = Layer.mergeAll(
      storeLayer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-assistant-mentions-" }),
      Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, alwaysOnAgentEnabled: true }),
        streamChanges: Stream.empty,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(shell),
        receiptStatus: () => Effect.succeed("accepted" as const),
        hasReceipt: (id) =>
          Ref.get(sends).pipe(Effect.map((all) => all.some((send) => send.commandId === id))),
        sendToThread: (input) =>
          Ref.update(sends, (all) => [...all, input]).pipe(Effect.as({} as never)),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({ streamChanges: Stream.empty }),
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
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
        [assistants.upsertBot(input), assistants.upsertBot(input)],
        { concurrency: 2 },
      );
      assert.sameMembers([bot.handle, other.handle], ["stevie", "stevie-2"]);
      assert.isFalse(bot.allowTeammateMentions);
      assert.isFalse(other.allowTeammateMentions);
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
      assert.strictEqual(
        yield* assistants.receiveMention({ ...ownerMention, app: "notion" }),
        threadId,
      );
      const shared = yield* assistants.upsertBot({ id: bot.id, allowTeammateMentions: true });
      assert.isTrue(shared.allowTeammateMentions);
      assert.strictEqual(shared.name, edited.name);
      assert.strictEqual(shared.instructions, input.instructions);
      assert.strictEqual(yield* assistants.receiveMention({ ...mention, app: "mail" }), threadId);

      const teammate = { ...mention, app: "workspace-chat", deliveryId: "message-2" };
      const results = yield* Effect.all(
        [assistants.receiveMention(teammate), assistants.receiveMention(teammate)],
        { concurrency: 2 },
      );
      assert.deepEqual(results, [threadId, threadId]);
      const sent = yield* Ref.get(sends);
      assert.lengthOf(sent, 4);
      assert.include(sent[0], { threadId, createdBy: "system", mode: "queue" });
      assert.include(sent[0]?.text, mention.text);
      assert.include(sent[0]?.text, input.instructions);

      const disabled = yield* assistants.upsertBot({ id: bot.id, allowTeammateMentions: false });
      assert.isFalse(disabled.allowTeammateMentions);
      assert.strictEqual(
        (yield* Effect.flip(assistants.receiveMention(teammate))).code,
        "notFound",
      );
      assert.strictEqual(yield* assistants.receiveMention(ownerMention), threadId);
      yield* assistants.deleteBot(bot.id);
      assert.isNull(yield* store.getBot(bot.id));
      assert.lengthOf(yield* Ref.get(sends), 4);

      const chatgpt = yield* assistants.upsertBot({
        name: "ChatGPT",
        handle: "chatgpt",
        icon: "bot",
        color: "green",
        externalProvider: "chatgpt",
        allowTeammateMentions: true,
        instructions: "",
        proactive: false,
        wakes: [],
      });
      assert.strictEqual(chatgpt.externalProvider, "chatgpt");
      assert.isString(chatgpt.avatarSeed);
      assert.isFalse(chatgpt.allowTeammateMentions);
      const stillPrivate = yield* assistants.upsertBot({
        id: chatgpt.id,
        allowTeammateMentions: true,
      });
      assert.isFalse(stillPrivate.allowTeammateMentions);

      const claudeCode = yield* assistants.upsertBot({
        name: "Claude Code",
        handle: "claude-code",
        icon: "bot",
        color: "amber",
        externalProvider: "claude-code",
        allowTeammateMentions: false,
        instructions: "",
        proactive: false,
        wakes: [],
      });
      assert.strictEqual(claudeCode.externalProvider, "claude-code");
      const sharedHarness = yield* assistants.upsertBot({
        id: claudeCode.id,
        allowTeammateMentions: true,
      });
      assert.isTrue(sharedHarness.allowTeammateMentions);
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

it.effect(
  "shares up to three onboarding proposals, keeps weekly discovery quiet, and remembers dismissals",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const settings = yield* Ref.make({ ...DEFAULT_SERVER_SETTINGS, alwaysOnAgentEnabled: false });
      const dependencies = Layer.mergeAll(
        storeLayer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-workflow-discovery-" }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Ref.get(settings),
          streamChanges: Stream.empty,
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({}),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ streamChanges: Stream.empty }),
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
        Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({}),
        Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
      );
      yield* Effect.gen(function* () {
        const store = yield* AlwaysOnStore;
        const assistant = yield* AlwaysOnService;
        yield* store.saveBot({
          ...defaultAgentBot(DateTime.formatIso(DateTime.makeUnsafe(NOW))),
          threadId: THREAD,
          projectId: shell.projectId,
        });
        yield* Ref.update(settings, (current) => ({ ...current, alwaysOnAgentEnabled: true }));
        const candidate = {
          title: "Summarize vendor invoices",
          proposal: "Each Friday, group new vendor invoices and report the totals.",
          kind: "routine",
          score: 10,
          examples: [
            {
              date: "2026-11-25",
              source: "chat:invoices-1",
              evidence: "Manually summarized invoices",
            },
            {
              date: "2026-11-27",
              source: "chat:invoices-2",
              evidence: "Manually summarized invoices",
            },
          ],
        } as const;
        const suggest = (mode: "initial" | "weekly" | "requested", keys: ReadonlyArray<string>) =>
          assistant.shareWorkflowSuggestions({
            threadId: THREAD,
            mode,
            suggestions: keys.map((key) => ({ ...candidate, key })),
          });
        const initial = yield* suggest("initial", ["invoices", "reports", "follow-ups"]);
        assert.lengthOf(initial, 3);
        yield* assistant.feedAction({ action: "dismiss", itemId: initial[0]!.itemId });
        const weekly = yield* suggest("weekly", ["invoices", "statements", "reminders"]);
        assert.lengthOf(weekly, 1);
        assert.strictEqual(weekly[0]?.card.dedupeKey, "workflow-discovery-weekly:statements");
        assert.deepStrictEqual(yield* suggest("weekly", ["reminders"]), []);
        assert.deepStrictEqual(yield* store.alertCardsForThread(THREAD), []);
        assert.deepStrictEqual(yield* suggest("requested", ["statements", "invoices"]), []);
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

it.effect("answers a private request through Claude alone, with no chat and no fallback", () =>
  Effect.gen(function* () {
    const sends = yield* Ref.make(0);
    const launches = yield* Ref.make(0);
    const replies = yield* Ref.make<ReadonlyArray<{ text: string; model: string }>>([]);
    const claude = ProviderInstanceId.make("claudeAgent");
    const local = ProviderInstanceId.make("pi");
    const provider = (instanceId: ProviderInstanceId, driver: string, status: "ready" | "error") =>
      ServerProvider.make({
        instanceId,
        driver: ProviderDriverKind.make(driver),
        displayName: driver === "claudeAgent" ? "Claude" : "Local",
        enabled: true,
        installed: true,
        version: null,
        status,
        auth: { status: "unknown" },
        checkedAt: "2026-11-30T15:00:00.000Z",
        models: [
          { slug: "sonnet", name: "Sonnet", isCustom: false, capabilities: null },
          { slug: "haiku", name: "Haiku", isCustom: false, capabilities: null },
        ],
        slashCommands: [],
        skills: [],
      });
    const providers = yield* Ref.make([provider(claude, "claudeAgent", "ready")]);
    const instance = (driverKind: string, privateReply: boolean) => ({
      instanceId: claude,
      driverKind: ProviderDriverKind.make(driverKind),
      enabled: true,
      ...(privateReply
        ? {
            privateReply: (input: { text: string; modelSelection: { model: string } }) =>
              Ref.update(replies, (all) => [
                ...all,
                { text: input.text, model: input.modelSelection.model },
              ]).pipe(Effect.as("Here you go.")),
          }
        : {}),
    });
    const instances = yield* Ref.make(instance("claudeAgent", true));
    const dependencies = Layer.mergeAll(
      storeLayer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-assistant-private-reply-" }),
      Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.succeed({
          ...DEFAULT_SERVER_SETTINGS,
          alwaysOnAgentEnabled: false,
          defaultModelSelection: { instanceId: claude, model: "haiku" },
        }),
        streamChanges: Stream.empty,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        sendToThread: () => Ref.update(sends, (n) => n + 1).pipe(Effect.as({} as never)),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({
        launch: () => Ref.update(launches, (n) => n + 1).pipe(Effect.as({} as never)),
      }),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        streamChanges: Stream.empty,
        getProviders: Ref.get(providers),
      }),
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
        getInstance: () => Ref.get(instances) as never,
      }),
      Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({}),
      Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
    );
    yield* Effect.gen(function* () {
      const assistants = yield* AlwaysOnService;
      const ask = (text: string) => assistants.privateReply({ editorProvider: claude, text });

      assert.strictEqual(yield* ask("Draft a polite no."), "Here you go.");
      assert.deepEqual(yield* Ref.get(replies), [{ text: "Draft a polite no.", model: "haiku" }]);
      assert.strictEqual(yield* Ref.get(sends), 0);
      assert.strictEqual(yield* Ref.get(launches), 0);
      assert.lengthOf((yield* assistants.state).bots, 0);

      // Anything but a Claude that can isolate the request is refused, never answered another way.
      for (const refused of [
        instance("pi", true),
        instance("claudeAgent", false),
        { ...instance("claudeAgent", true), enabled: false },
      ]) {
        yield* Ref.set(instances, refused as never);
        yield* Effect.flip(ask("Anything?"));
      }
      yield* Ref.set(instances, instance("claudeAgent", true));
      yield* Ref.set(providers, [provider(claude, "claudeAgent", "error")]);
      yield* Effect.flip(ask("Anything?"));
      yield* Ref.set(providers, [provider(local, "pi", "ready")]);
      yield* Effect.flip(ask("Anything?"));
      assert.lengthOf(yield* Ref.get(replies), 1);

      yield* Ref.set(providers, [provider(claude, "claudeAgent", "ready")]);
      yield* Ref.set(instances, {
        ...instance("claudeAgent", false),
        privateReply: () => Effect.fail(new TextGenerationError({ operation: "x", detail: "d" })),
      } as never);
      const failed = yield* Effect.flip(ask("Anything?"));
      assert.notInclude(failed.message, "Anything?");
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
