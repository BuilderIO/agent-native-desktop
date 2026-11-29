// The always-on agent: long-running bot threads, their scheduled wakes, and the cards a bot shares
// with the person. A bot is an ordinary thread plus a row here; wakes are ordinary scheduled
// tasks bound to that thread, so runs, approvals and push all reuse what threads already have.
import {
  ALWAYS_ON_DEFAULT_BOT_ID,
  AlwaysOnError,
  AlwaysOnFeedItemId,
  type AlwaysOnBot,
  type AlwaysOnBotId,
  type AlwaysOnFeedActionInput,
  type AlwaysOnFeedActionResult,
  type AlwaysOnHermesStatus,
  type AlwaysOnMemoryDocument,
  type AlwaysOnMemoryEditInput,
  type AlwaysOnMemoryReadResult,
  type AlwaysOnSkillDeleteInput,
  type AlwaysOnSkillDeleteResult,
  type AlwaysOnSkillDocument,
  type AlwaysOnSkillEditInput,
  type AlwaysOnSkillListResult,
  type AlwaysOnSkillReadInput,
  type AlwaysOnState,
  type AlwaysOnUpsertBotInput,
  type AlwaysOnWake,
  type AlwaysOnWakeNowInput,
  type AlwaysOnWakeNowResult,
  CommandId,
  type ModelSelection,
  type ProactiveCard,
  type ProjectId,
  ProviderInstanceId,
  type ScheduledTaskUpsertInput,
  ThreadId,
} from "@t3tools/contracts";
import {
  decideAlwaysOnDelivery,
  isSafeAlwaysOnAppPath,
  type AlwaysOnDropReason,
} from "@t3tools/shared/alwaysOnPolicy";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { modelSelectionCommandType } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as BuilderGatewayService from "../builderGateway/BuilderGatewayService.ts";
import {
  HERMES_BUILDER_ENVIRONMENT_NAMES,
  hermesBuilderEnvironment,
  hermesBuilderModelSlug,
  type BuilderHermesRoute,
} from "../builderGateway/hermesRoute.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { AlwaysOnStore } from "./AlwaysOnStore.ts";
import { WELCOME_WAKE_ID, defaultAgentBot, wakePrompt } from "./defaults.ts";
import {
  HERMES_INSTANCE_ID,
  makeHermesProbe,
  makeHermesToolsets,
  registerHermes,
  type HermesProbe,
} from "./hermes.ts";
import { checkHermesEngine, type HermesEngine } from "./hermesEngine.ts";
import { makeHermesHome } from "./hermesHome.ts";

const FEED_LIMIT = 60;
const RELEASE_POLL_INTERVAL = Duration.seconds(60);
const MAX_BOTS = 12;
// A Hermes that cannot answer is checked again soon, because connecting a provider happens outside
// the app. One that answers is checked rarely: each check is a real prompt.
const ENGINE_RECHECK_FAILING = Duration.minutes(5);
const ENGINE_RECHECK_REPLYING = Duration.minutes(60);
const ENGINE_LOOP_INTERVAL = Duration.minutes(1);
const HERMES_REGISTERED_MARKER = "always-on-hermes-registered";

interface HermesBlock {
  readonly reason: "notHermes" | "notReady";
  readonly detail?: string;
}

const engineDetail = (engine: HermesEngine) => (engine.state === "replying" ? "" : engine.detail);

interface EngineCheck {
  readonly key: string;
  readonly engine: HermesEngine;
  /** Set when Hermes only replies through the Builder.io connection, which it has no provider of its own for. */
  readonly route: BuilderHermesRoute | null;
  readonly checkedAtMs: number;
}

/** A new Hermes binary or version, or a Builder.io connection coming or going, is a new engine to check. */
const engineKey = (probe: HermesProbe, route: BuilderHermesRoute | null) =>
  `${probe.path ?? ""}|${probe.version ?? ""}|${route?.model ?? ""}`;

const routeEnvironment = (route: BuilderHermesRoute): NodeJS.ProcessEnv =>
  Object.fromEntries(hermesBuilderEnvironment(route).map((entry) => [entry.name, entry.value]));

export type ShareCardResult =
  | { readonly status: "delivered"; readonly itemId: AlwaysOnFeedItemId }
  | { readonly status: "held"; readonly itemId: AlwaysOnFeedItemId; readonly releaseAt: string }
  | {
      readonly status: "dropped";
      readonly reason: AlwaysOnDropReason;
      readonly retryAt: string | null;
    };

export class AlwaysOnService extends Context.Service<
  AlwaysOnService,
  {
    readonly state: Effect.Effect<AlwaysOnState, AlwaysOnError>;
    readonly subscribe: Stream.Stream<AlwaysOnState, AlwaysOnError>;
    readonly upsertBot: (
      input: AlwaysOnUpsertBotInput,
    ) => Effect.Effect<AlwaysOnBot, AlwaysOnError>;
    /** Creates the bot's long-running thread on first use and returns the bot with it bound. */
    readonly ensureBot: (id: AlwaysOnBotId) => Effect.Effect<AlwaysOnBot, AlwaysOnError>;
    readonly deleteBot: (id: AlwaysOnBotId) => Effect.Effect<void, AlwaysOnError>;
    readonly feedAction: (
      input: AlwaysOnFeedActionInput,
    ) => Effect.Effect<AlwaysOnFeedActionResult, AlwaysOnError>;
    readonly setupHermes: Effect.Effect<AlwaysOnHermesStatus, AlwaysOnError>;
    readonly memoryRead: Effect.Effect<AlwaysOnMemoryReadResult, AlwaysOnError>;
    readonly memoryEdit: (
      input: AlwaysOnMemoryEditInput,
    ) => Effect.Effect<AlwaysOnMemoryDocument, AlwaysOnError>;
    readonly skillList: Effect.Effect<AlwaysOnSkillListResult, AlwaysOnError>;
    readonly skillRead: (
      input: AlwaysOnSkillReadInput,
    ) => Effect.Effect<AlwaysOnSkillDocument, AlwaysOnError>;
    readonly skillEdit: (
      input: AlwaysOnSkillEditInput,
    ) => Effect.Effect<AlwaysOnSkillDocument, AlwaysOnError>;
    readonly skillDelete: (
      input: AlwaysOnSkillDeleteInput,
    ) => Effect.Effect<AlwaysOnSkillDeleteResult, AlwaysOnError>;
    readonly wakeNow: (
      input: AlwaysOnWakeNowInput,
    ) => Effect.Effect<AlwaysOnWakeNowResult, AlwaysOnError>;
    /** A bot thread's agent shares a card. Anything else is refused. */
    readonly shareCard: (input: {
      readonly threadId: ThreadId;
      readonly card: ProactiveCard;
    }) => Effect.Effect<ShareCardResult, AlwaysOnError>;
    /** Brings stored wakes in line with the bots and the Labs switches. */
    readonly sync: Effect.Effect<void, AlwaysOnError>;
  }
>()("t3/alwaysOn/AlwaysOnService") {}

const failure = (message: string, extra?: { botId?: AlwaysOnBotId | undefined; cause?: unknown }) =>
  new AlwaysOnError({
    message,
    ...(extra?.botId === undefined ? {} : { botId: extra.botId }),
    ...(extra?.cause === undefined ? {} : { cause: extra.cause }),
  });

const isoAt = (epochMs: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMs));

const make = Effect.gen(function* () {
  const store = yield* AlwaysOnStore;
  const settings = yield* ServerSettings.ServerSettingsService;
  const threadLaunch = yield* ThreadLaunch.ThreadLaunchService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const relay = yield* AgentAwarenessRelay.AgentAwarenessRelay;
  const random = yield* SecureRandom.SecureRandom;
  const detectHermes = yield* makeHermesProbe;
  const applyHermesToolsets = yield* makeHermesToolsets;
  const hermesHome = yield* makeHermesHome;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const userHome = yield* HostProcess.HomeDirectory;
  const builder = yield* BuilderGatewayService.BuilderGatewayService;
  const currentRoute = Effect.map(builder.hermesRoute, Option.getOrNull);
  const engineCache = yield* Ref.make<EngineCheck | null>(null);
  const engineLock = yield* Semaphore.make(1);
  const changes = yield* PubSub.sliding<void>(1);
  // One writer for a bot's thread and wake tasks, so a double open never launches twice.
  const lifecycle = yield* Semaphore.make(1);

  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const getSettings = settings.getSettings.pipe(
    Effect.mapError((cause) => failure("Could not read settings.", { cause })),
  );
  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
  const notify = PubSub.publish(changes, undefined).pipe(Effect.asVoid);

  const hermesStatus: Effect.Effect<AlwaysOnHermesStatus, AlwaysOnError> = Effect.gen(function* () {
    const current = yield* getSettings;
    const registered = Object.hasOwn(current.providerInstances, HERMES_INSTANCE_ID);
    const probe = yield* detectHermes();
    const checked = yield* Ref.get(engineCache);
    const route = yield* currentRoute;
    const engine =
      probe.path !== null && checked?.key === engineKey(probe, route) ? checked.engine : null;
    return {
      installed: probe.path !== null,
      version: probe.version,
      providerInstanceId: registered ? HERMES_INSTANCE_ID : null,
      installing: false,
      installError: null,
      ...(engine === null ? {} : { engine: engine.state }),
      ...(engine === null || engine.state === "replying" ? {} : { engineDetail: engine.detail }),
    };
  });

  const nowMs = Effect.map(DateTime.now, DateTime.toEpochMillis);

  /** Asks Hermes for a real reply and keeps the answer. One check at a time. */
  const checkEngine = (
    probe: HermesProbe & { readonly path: string },
    route: BuilderHermesRoute | null,
  ) =>
    engineLock.withPermits(1)(
      Effect.gen(function* () {
        const own = yield* Effect.promise(() =>
          checkHermesEngine({ command: probe.path, cwd: userHome }),
        );
        let engine: HermesEngine = own;
        let routed: BuilderHermesRoute | null = null;
        // Only a Hermes with no provider of its own borrows the Builder.io connection; one whose own
        // provider is failing is reported as it is, not quietly replaced.
        if (own.state === "needsProvider" && route !== null) {
          const attempt = yield* Effect.promise(() =>
            checkHermesEngine({
              command: probe.path,
              cwd: userHome,
              env: { ...process.env, ...routeEnvironment(route) },
              model: hermesBuilderModelSlug(route),
            }),
          );
          if (attempt.state === "replying") {
            engine = attempt;
            routed = route;
          } else {
            engine = {
              state: "needsProvider",
              detail: `${own.detail} Routing through Builder.io failed too: ${engineDetail(attempt)}`,
            };
          }
        }
        yield* Ref.set(engineCache, {
          key: engineKey(probe, route),
          engine,
          route: routed,
          checkedAtMs: yield* nowMs,
        });
        yield* notify;
        return engine;
      }),
    );

  const markerPath = path.join(config.stateDir, HERMES_REGISTERED_MARKER);

  /** Registers Hermes as a provider and remembers that, so removing it in Settings sticks. */
  const registerHermesOnce = Effect.fn("AlwaysOnService.registerHermesOnce")(function* (
    commandPath: string,
  ) {
    // Before Hermes can be chosen, so the Agent's first run is already an assistant, not a coder.
    const toolsets = yield* applyHermesToolsets(commandPath).pipe(
      Effect.mapError((cause) => failure("Could not set Hermes up as an assistant.", { cause })),
    );
    if (toolsets.state === "unchecked") {
      return yield* failure(`Could not set Hermes up as an assistant: ${toolsets.detail}`);
    }
    yield* registerHermes(settings, commandPath).pipe(
      Effect.mapError((cause) => failure("Could not register Hermes.", { cause })),
    );
    yield* fs
      .writeFileString(markerPath, commandPath)
      .pipe(
        Effect.catch((cause) => Effect.logWarning("could not record Hermes registration", cause)),
      );
    yield* providers
      .refreshInstance(ProviderInstanceId.make(HERMES_INSTANCE_ID))
      .pipe(Effect.ignoreCause({ log: true }));
  });

  /**
   * Hermes sessions get the Builder.io routing only while that is how Hermes answers, so a provider
   * the person connects to Hermes later is not overridden by variables left over from before.
   */
  const syncHermesEnvironment = Effect.gen(function* () {
    const instance = (yield* getSettings).providerInstances[HERMES_INSTANCE_ID];
    if (instance === undefined) return;
    const checked = yield* Ref.get(engineCache);
    const wanted =
      checked?.engine.state === "replying" && checked.route !== null
        ? hermesBuilderEnvironment(checked.route)
        : [];
    const existing = instance.environment ?? [];
    const next = [
      ...existing.filter((entry) => !HERMES_BUILDER_ENVIRONMENT_NAMES.has(entry.name)),
      ...wanted,
    ];
    const unchanged =
      next.length === existing.length &&
      next.every((entry, index) => {
        const before = existing[index];
        return before?.name === entry.name && before.value === entry.value;
      });
    if (unchanged) return;
    yield* settings
      .updateProviderInstance({
        operation: "upsert",
        instanceId: HERMES_INSTANCE_ID,
        instance: { ...instance, environment: next },
      })
      .pipe(
        Effect.mapError((cause) =>
          failure("Could not route Hermes through Builder.io.", { cause }),
        ),
      );
    yield* providers
      .refreshInstance(ProviderInstanceId.make(HERMES_INSTANCE_ID))
      .pipe(Effect.ignoreCause({ log: true }));
  });

  /** Memory and skills are Hermes's own, so they are only offered while the Agent can run on it. */
  const hermesGate = Effect.fn("AlwaysOnService.hermesGate")(function* () {
    const checked = yield* Ref.get(engineCache);
    if (checked?.engine.state === "replying") return null;
    const probe = yield* detectHermes();
    if (probe.path === null) return { reason: "notHermes" } satisfies HermesBlock;
    return {
      reason: "notReady",
      ...(checked === null ? {} : { detail: engineDetail(checked.engine) }),
    } satisfies HermesBlock;
  });
  const requireHermes = Effect.gen(function* () {
    if ((yield* hermesGate()) !== null) {
      return yield* new AlwaysOnError({
        message: "The Agent isn't running on Hermes yet, so it has no memory or skills to show.",
        code: "unavailable",
      });
    }
  });
  const unavailableResult = (blocked: HermesBlock) =>
    ({
      state: "unavailable",
      reason: blocked.reason,
      ...(blocked.detail === undefined ? {} : { detail: blocked.detail }),
    }) as const;

  const state: AlwaysOnService["Service"]["state"] = Effect.gen(function* () {
    const [bots, feed, unreadCount, hermes] = yield* Effect.all([
      store.listBots,
      store.listFeed(FEED_LIMIT),
      store.unreadCount,
      hermesStatus,
    ]);
    return { bots, feed, unreadCount, hermes, timeZone };
  });

  const ensureDefaultBot = Effect.gen(function* () {
    const existing = yield* store.getBot(ALWAYS_ON_DEFAULT_BOT_ID);
    if (existing !== null) return existing;
    const bot = defaultAgentBot(yield* nowIso);
    yield* store.saveBot(bot);
    return bot;
  });

  /** Hermes when it is registered and ready, else the person's default, else any ready provider. */
  const defaultModel = Effect.fn("AlwaysOnService.defaultModel")(function* (
    hermesReplies: boolean,
  ): Effect.fn.Return<ModelSelection, AlwaysOnError> {
    const available = yield* providers.getProviders;
    const ready = available.filter((provider) => provider.enabled && provider.status === "ready");
    // Hermes starts without a model provider and then fails every turn, so ready is not enough.
    const preferred = hermesReplies
      ? ready.find((provider) => provider.instanceId === HERMES_INSTANCE_ID)
      : undefined;
    // Through Builder.io, Hermes's own default model is one the gateway does not serve.
    const routed = hermesReplies ? ((yield* Ref.get(engineCache))?.route ?? null) : null;
    const pick = (provider: (typeof ready)[number] | undefined) => {
      if (provider === undefined) return undefined;
      if (routed !== null && provider.instanceId === HERMES_INSTANCE_ID) {
        return {
          instanceId: provider.instanceId,
          model: hermesBuilderModelSlug(routed),
        } as ModelSelection;
      }
      const model = provider.models.find((entry) => entry.isDefault) ?? provider.models[0];
      return model === undefined
        ? undefined
        : ({ instanceId: provider.instanceId, model: model.slug } as ModelSelection);
    };
    const fromHermes = pick(preferred);
    if (fromHermes !== undefined) return fromHermes;
    const configured = (yield* getSettings).defaultModelSelection;
    if (configured !== null) return configured;
    for (const provider of ready) {
      // Hermes is only ever chosen above, once it has answered.
      if (provider.instanceId === HERMES_INSTANCE_ID) continue;
      const selection = pick(provider);
      if (selection !== undefined) return selection;
    }
    return yield* failure(
      "No model is ready. Connect a provider in Settings → Providers, then open the Assistant again.",
    );
  });

  const hermesReplying = Effect.map(
    Ref.get(engineCache),
    (checked) => checked?.engine.state === "replying",
  );

  const resolveModel = Effect.fn("AlwaysOnService.resolveModel")(function* (
    bot: AlwaysOnBot,
  ): Effect.fn.Return<ModelSelection, AlwaysOnError> {
    if (bot.modelSelection !== null) return bot.modelSelection;
    return yield* defaultModel(yield* hermesReplying);
  });

  const sameModel = (left: ModelSelection, right: ModelSelection) =>
    left.instanceId === right.instanceId && left.model === right.model;

  /**
   * An unpinned bot's chat sits on the default it started with, so it moves when Hermes starts or
   * stops answering. A model picked in the chat is not the default under either verdict and stays.
   */
  const followEngine = Effect.fn("AlwaysOnService.followEngine")(function* (bot: AlwaysOnBot) {
    if (bot.modelSelection !== null || bot.threadId === null) return;
    const replying = yield* hermesReplying;
    const target = yield* defaultModel(replying);
    const previous = yield* Effect.option(defaultModel(!replying));
    if (Option.isNone(previous) || sameModel(previous.value, target)) return;
    const shell = yield* threads
      .getThreadShell(bot.threadId)
      .pipe(
        Effect.mapError((cause) =>
          failure(`Could not read ${bot.name}'s chat.`, { botId: bot.id, cause }),
        ),
      );
    // A run in flight keeps its model; the next pass of the loop moves the chat once it ends.
    if (shell === null || shell.deletedAt !== null || shell.activeRunId !== null) return;
    if (!sameModel(shell.modelSelection, previous.value)) return;
    yield* threads
      .dispatch({
        type: modelSelectionCommandType(shell.providerInstanceId, target),
        threadId: bot.threadId,
        commandId: CommandId.make(`always-on-follow:${yield* random.uuidV4()}`),
        modelSelection: target,
      })
      .pipe(
        Effect.mapError((cause) =>
          failure(`Could not move ${bot.name}'s chat to ${target.model}.`, {
            botId: bot.id,
            cause,
          }),
        ),
      );
    yield* Effect.logInfo("always-on chat followed the engine", {
      botId: bot.id,
      from: shell.modelSelection,
      to: target,
    });
  });

  const followEngineAll = Effect.gen(function* () {
    for (const bot of yield* store.listBots) {
      yield* followEngine(bot).pipe(
        Effect.catch((error) => Effect.logWarning("always-on engine follow failed", error)),
      );
    }
  });

  const wakeTask = (
    bot: AlwaysOnBot,
    binding: { readonly threadId: ThreadId; readonly projectId: ProjectId },
    wake: AlwaysOnWake,
    enabled: boolean,
    model: ModelSelection,
  ): ScheduledTaskUpsertInput => ({
    ...(wake.scheduledTaskId == null ? {} : { id: wake.scheduledTaskId }),
    title: `${bot.name}: ${wake.title}`,
    prompt: wakePrompt({
      botInstructions: bot.instructions,
      wakeTitle: wake.title,
      wakePrompt: wake.prompt,
    }),
    enabled,
    schedule: {
      type: "fixed_time",
      timeOfDay: wake.timeOfDay,
      ...(wake.weekdays === undefined ? {} : { weekdays: wake.weekdays }),
    },
    projectId: binding.projectId,
    threadId: binding.threadId,
    threadMode: "continue",
    workspaceStrategy: { type: "root" },
    modelSelection: model,
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdBy: "system",
    creationSource: "server",
  });

  /** Saves each wake's task and records the task id on the wake. Idempotent for a bound thread. */
  const syncWakes = Effect.fn("AlwaysOnService.syncWakes")(function* (
    bot: AlwaysOnBot,
  ): Effect.fn.Return<AlwaysOnBot, AlwaysOnError> {
    if (bot.threadId === null || bot.projectId === null) return bot;
    const current = yield* getSettings;
    const live =
      current.alwaysOnAgentEnabled &&
      current.alwaysOnProactiveEnabled &&
      current.alwaysOn.frequency !== "none" &&
      bot.proactive;
    const model = yield* resolveModel(bot);
    const wakes: AlwaysOnWake[] = [];
    for (const wake of bot.wakes) {
      const { task } = yield* scheduledTasks
        .upsert(
          wakeTask(
            bot,
            { threadId: bot.threadId, projectId: bot.projectId },
            wake,
            live && wake.enabled && wake.manual !== true,
            model,
          ),
        )
        .pipe(
          Effect.mapError((cause) =>
            failure(`Could not schedule "${wake.title}".`, { botId: bot.id, cause }),
          ),
        );
      wakes.push({ ...wake, scheduledTaskId: task.id });
    }
    const saved = { ...bot, wakes, updatedAt: yield* nowIso };
    yield* store.saveBot(saved);
    return saved;
  });

  const launchThread = Effect.fn("AlwaysOnService.launchThread")(function* (bot: AlwaysOnBot) {
    const { projectId } = yield* folders.ensureScratchProject.pipe(
      Effect.mapError((cause) => failure("Could not prepare a folder for the bot.", { cause })),
    );
    const model = yield* resolveModel(bot);
    const threadId = ThreadId.make(`always-on-${bot.id}`);
    yield* threadLaunch
      .launch({
        commandId: CommandId.make(`always-on-launch:${bot.id}`),
        threadId,
        projectId,
        title: bot.name,
        titleRenamed: true,
        modelSelection: model,
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError((cause) =>
          failure(`Could not start ${bot.name}'s chat.`, { botId: bot.id, cause }),
        ),
      );
    yield* store.bindBotThread({ id: bot.id, threadId, projectId });
    return { ...bot, threadId, projectId };
  });

  /** The agent introduces itself in a brand-new chat, so the first minute is not an empty page. */
  const welcome = Effect.fn("AlwaysOnService.welcome")(
    function* (bot: AlwaysOnBot) {
      const current = yield* getSettings;
      if (!current.alwaysOnProactiveEnabled || current.alwaysOn.frequency === "none") return;
      const wake = bot.wakes.find((entry) => entry.id === WELCOME_WAKE_ID);
      if (wake?.scheduledTaskId == null) return;
      yield* scheduledTasks.runNow({ id: wake.scheduledTaskId });
    },
    Effect.catch((error) => Effect.logWarning("always-on welcome did not run", error)),
  );

  const ensureBot: AlwaysOnService["Service"]["ensureBot"] = (id) =>
    lifecycle.withPermit(
      Effect.gen(function* () {
        const bot = yield* store.getBot(id);
        if (bot === null) return yield* failure("That bot no longer exists.", { botId: id });
        const firstOpen = bot.threadId === null;
        const bound = firstOpen ? yield* launchThread(bot) : bot;
        const synced = yield* syncWakes(bound);
        yield* notify;
        if (firstOpen && synced.isDefault) yield* welcome(synced);
        return synced;
      }),
    );

  const upsertBot: AlwaysOnService["Service"]["upsertBot"] = (input) =>
    lifecycle.withPermit(
      Effect.gen(function* () {
        const now = yield* nowIso;
        const existing = input.id === undefined ? null : yield* store.getBot(input.id);
        if (input.id !== undefined && existing === null) {
          return yield* failure("That bot no longer exists.", { botId: input.id });
        }
        if (existing === null && (yield* store.listBots).length >= MAX_BOTS) {
          return yield* failure(`You can keep up to ${MAX_BOTS} bots.`);
        }
        const wakes = input.wakes.map((wake) => ({
          ...wake,
          scheduledTaskId:
            existing?.wakes.find((entry) => entry.id === wake.id)?.scheduledTaskId ?? null,
        }));
        const removed = (existing?.wakes ?? []).filter(
          (entry) => !wakes.some((wake) => wake.id === entry.id),
        );
        for (const wake of removed) {
          if (wake.scheduledTaskId == null) continue;
          yield* scheduledTasks
            .delete({ id: wake.scheduledTaskId })
            .pipe(
              Effect.mapError((cause) =>
                failure(`Could not remove "${wake.title}".`, { botId: existing?.id, cause }),
              ),
            );
        }
        const bot: AlwaysOnBot = {
          id: existing?.id ?? (`bot-${(yield* random.uuidV4()).slice(0, 8)}` as AlwaysOnBotId),
          name: input.name,
          icon: input.icon,
          isDefault: existing?.isDefault ?? false,
          instructions: input.instructions,
          proactive: input.proactive,
          wakes,
          threadId: existing?.threadId ?? null,
          projectId: existing?.projectId ?? null,
          modelSelection: existing?.modelSelection ?? null,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        yield* store.saveBot(bot);
        const synced = yield* syncWakes(bot);
        yield* notify;
        return synced;
      }),
    );

  const deleteBot: AlwaysOnService["Service"]["deleteBot"] = (id) =>
    lifecycle.withPermit(
      Effect.gen(function* () {
        const bot = yield* store.getBot(id);
        if (bot === null) return;
        if (bot.isDefault) {
          return yield* failure("The agent can be paused but not deleted.", { botId: id });
        }
        for (const wake of bot.wakes) {
          if (wake.scheduledTaskId == null) continue;
          yield* scheduledTasks
            .delete({ id: wake.scheduledTaskId })
            .pipe(
              Effect.mapError((cause) =>
                failure(`Could not remove "${wake.title}".`, { botId: id, cause }),
              ),
            );
        }
        yield* store.deleteBot(id);
        yield* notify;
      }),
    );

  const feedAction: AlwaysOnService["Service"]["feedAction"] = Effect.fn(
    "AlwaysOnService.feedAction",
  )(function* (input) {
    const scope = { itemId: input.itemId, botId: input.botId };
    const at = yield* nowIso;
    const changed =
      input.action === "read" ? yield* store.markRead(scope, at) : yield* store.dismiss(scope, at);
    if (changed > 0) yield* notify;
    return { changed };
  });

  const setupHermes: AlwaysOnService["Service"]["setupHermes"] = Effect.gen(function* () {
    const probe = yield* detectHermes();
    if (probe.path === null) {
      return yield* failure(
        "Hermes isn't installed on this machine. Install it, then check again.",
      );
    }
    yield* registerHermesOnce(probe.path);
    yield* checkEngine({ ...probe, path: probe.path }, yield* currentRoute);
    yield* syncHermesEnvironment;
    yield* notify;
    return yield* hermesStatus;
  });

  const memoryRead: AlwaysOnService["Service"]["memoryRead"] = Effect.flatMap(
    hermesGate(),
    (blocked) =>
      blocked === null ? hermesHome.memoryRead : Effect.succeed(unavailableResult(blocked)),
  );
  const memoryEdit: AlwaysOnService["Service"]["memoryEdit"] = (input) =>
    requireHermes.pipe(Effect.andThen(hermesHome.memoryEdit(input)));
  const skillList: AlwaysOnService["Service"]["skillList"] = Effect.flatMap(
    hermesGate(),
    (blocked) =>
      blocked === null ? hermesHome.skillList : Effect.succeed(unavailableResult(blocked)),
  );
  const skillRead: AlwaysOnService["Service"]["skillRead"] = (input) =>
    requireHermes.pipe(Effect.andThen(hermesHome.skillRead(input)));
  const skillEdit: AlwaysOnService["Service"]["skillEdit"] = (input) =>
    requireHermes.pipe(Effect.andThen(hermesHome.skillEdit(input)));
  const skillDelete: AlwaysOnService["Service"]["skillDelete"] = (input) =>
    requireHermes.pipe(Effect.andThen(hermesHome.skillDelete(input)));

  const wakeNow: AlwaysOnService["Service"]["wakeNow"] = Effect.fn("AlwaysOnService.wakeNow")(
    function* (input) {
      const bot = yield* ensureBot(input.botId);
      const wake =
        bot.wakes.find((entry) => entry.id === input.wakeId) ??
        (input.wakeId === undefined ? bot.wakes[0] : undefined);
      if (wake?.scheduledTaskId == null || bot.threadId === null) {
        return yield* failure("This bot has no wake to run.", { botId: bot.id });
      }
      const ran = yield* scheduledTasks
        .runNow({ id: wake.scheduledTaskId })
        .pipe(
          Effect.mapError((cause) =>
            failure(`Could not run "${wake.title}".`, { botId: bot.id, cause }),
          ),
        );
      return { threadId: ran.threadId ?? bot.threadId };
    },
  );

  const shareCard: AlwaysOnService["Service"]["shareCard"] = Effect.fn("AlwaysOnService.shareCard")(
    function* (input) {
      const current = yield* getSettings;
      if (!current.alwaysOnAgentEnabled || !current.alwaysOnProactiveEnabled) {
        return yield* failure("Proactive sharing is turned off in Settings → Labs.");
      }
      const bot = yield* store.botForThread(input.threadId);
      if (bot === null) {
        return yield* failure("Only an always-on bot can share cards with the person.");
      }
      if (!bot.proactive) {
        return yield* failure(`${bot.name} is paused, so it can't share cards.`, { botId: bot.id });
      }
      const { card } = input;
      if (card.app !== undefined) {
        if (!current.alwaysOnAppCardsEnabled) {
          return yield* failure("App views in cards are turned off in Settings → Labs.", {
            botId: bot.id,
          });
        }
        if (!isSafeAlwaysOnAppPath(card.app.path)) {
          return yield* failure("An app view's path must be a plain path inside the app.", {
            botId: bot.id,
          });
        }
      }
      const nowMs = (yield* DateTime.now).epochMilliseconds;
      const decision = decideAlwaysOnDelivery({
        nowMs,
        timeZone,
        settings: current.alwaysOn,
        urgency: card.urgency,
        dedupeKey: card.dedupeKey ?? null,
        recent: yield* store.recentCards(nowMs),
      });
      if (decision.action === "drop") {
        return {
          status: "dropped",
          reason: decision.reason,
          retryAt: decision.retryAtMs === null ? null : isoAt(decision.retryAtMs),
        } as const;
      }
      const itemId = AlwaysOnFeedItemId.make(`card-${yield* random.uuidV4()}`);
      const held = decision.action === "hold";
      yield* store.insertCard({
        id: itemId,
        botId: bot.id,
        threadId: input.threadId,
        card,
        status: held ? "held" : "delivered",
        createdAtMs: nowMs,
        releaseAtMs: held ? decision.releaseAtMs : null,
      });
      yield* notify;
      return held
        ? ({
            status: "held",
            itemId,
            releaseAt: isoAt(decision.releaseAtMs),
          } as const)
        : ({ status: "delivered", itemId } as const);
    },
  );

  const releaseDue = Effect.gen(function* () {
    const due = yield* store.heldDue((yield* DateTime.now).epochMilliseconds);
    if (due.length === 0) return;
    yield* store.releaseHeld(due.map((item) => item.id));
    for (const threadId of new Set(due.map((item) => item.threadId))) {
      yield* relay.publishThread(threadId);
    }
    yield* notify;
  });

  const sync: AlwaysOnService["Service"]["sync"] = lifecycle.withPermit(
    Effect.gen(function* () {
      const bots = yield* store.listBots;
      for (const bot of bots) yield* syncWakes(bot);
    }),
  );

  const subscribe: AlwaysOnService["Service"]["subscribe"] = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading so a change during the first read is not lost.
      const subscription = yield* PubSub.subscribe(changes);
      return Stream.concat(
        Stream.fromEffect(state),
        Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => state)),
      );
    }),
  );

  // Seeds the Assistant, opens its thread and schedules its wakes without waiting for a visit to
  // the tab, then follows Labs changes. A failure is logged and retried at the next change.
  const startup = Effect.gen(function* () {
    const current = yield* getSettings;
    if (current.alwaysOnAgentEnabled) {
      yield* ensureDefaultBot;
      yield* ensureBot(ALWAYS_ON_DEFAULT_BOT_ID).pipe(
        Effect.catch((error) => Effect.logWarning("always-on startup deferred", error)),
      );
    }
  });

  /** Hermes is only the Agent's engine when it can answer, so it is registered once it does. */
  const maintainHermes = Effect.gen(function* () {
    const probe = yield* detectHermes();
    if (probe.path === null) return;
    const withPath = { ...probe, path: probe.path };
    const checked = yield* Ref.get(engineCache);
    const route = yield* currentRoute;
    const age = (yield* nowMs) - (checked?.checkedAtMs ?? 0);
    const due =
      checked === null ||
      checked.key !== engineKey(probe, route) ||
      age >=
        Duration.toMillis(
          checked.engine.state === "replying" ? ENGINE_RECHECK_REPLYING : ENGINE_RECHECK_FAILING,
        );
    const engine = due ? yield* checkEngine(withPath, route) : checked.engine;
    yield* syncHermesEnvironment;
    // The Agent's wakes pick their model when synced, so a changed verdict has to resync them.
    if (engine.state !== checked?.engine.state) yield* sync;
    yield* followEngineAll;
    if (engine.state !== "replying") return;
    const current = yield* getSettings;
    if (Object.hasOwn(current.providerInstances, HERMES_INSTANCE_ID)) return;
    if (yield* fs.exists(markerPath).pipe(Effect.orElseSucceed(() => false))) return;
    yield* registerHermesOnce(probe.path);
    yield* syncHermesEnvironment;
    yield* sync;
    yield* followEngineAll;
    yield* notify;
  });

  yield* startup.pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped);
  yield* maintainHermes.pipe(
    Effect.catch((error) => Effect.logWarning("hermes check failed", error)),
    Effect.repeat(Schedule.spaced(ENGINE_LOOP_INTERVAL)),
    Effect.forkScoped,
  );
  yield* releaseDue.pipe(
    Effect.catch((error) => Effect.logWarning("always-on release failed", error)),
    Effect.repeat(Schedule.spaced(RELEASE_POLL_INTERVAL)),
    Effect.forkScoped,
  );
  yield* settings.streamChanges.pipe(
    Stream.map(
      (next) =>
        `${next.alwaysOnAgentEnabled}|${next.alwaysOnProactiveEnabled}|${next.alwaysOnAppCardsEnabled}|${next.alwaysOn.frequency}`,
    ),
    Stream.changes,
    Stream.drop(1),
    Stream.runForEach(() =>
      startup.pipe(
        Effect.andThen(sync),
        Effect.andThen(notify),
        Effect.catch((error) => Effect.logWarning("always-on settings sync failed", error)),
      ),
    ),
    Effect.forkScoped,
  );

  // Providers finish probing after boot, so the first startup often finds none ready. Starting
  // again as each one becomes ready is what opens the agent's chat, and so its welcome, without a
  // visit to the tab, and moves wakes onto Hermes once it is ready.
  yield* providers.streamChanges.pipe(
    Stream.map((all) =>
      all
        .filter((provider) => provider.enabled && provider.status === "ready")
        .map((provider) => provider.instanceId)
        .toSorted()
        .join("|"),
    ),
    Stream.changes,
    Stream.filter((ready) => ready !== ""),
    Stream.runForEach(() =>
      startup.pipe(
        Effect.andThen(notify),
        Effect.catch((error) => Effect.logWarning("always-on provider sync failed", error)),
      ),
    ),
    Effect.forkScoped,
  );

  return AlwaysOnService.of({
    state,
    subscribe,
    upsertBot,
    ensureBot,
    deleteBot,
    feedAction,
    setupHermes,
    memoryRead,
    memoryEdit,
    skillList,
    skillRead,
    skillEdit,
    skillDelete,
    wakeNow,
    shareCard,
    sync,
  });
});

export const layer = Layer.effect(AlwaysOnService, make);
