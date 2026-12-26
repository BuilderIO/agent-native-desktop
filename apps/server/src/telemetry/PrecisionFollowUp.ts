/**
 * Labels for the follow-up signal: which public Store app or mod, what the run did and what came
 * next. Only values from fixed lists leave here. Held in memory until that is known or the app quits.
 *
 * @module PrecisionFollowUp
 */
import { LABS_WORKSPACE_ID } from "@agent-native/shell/appProfile";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { storeSearchCatalog } from "../agentNativeApps/storeSearch.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import { PRECISION_SHADOW_EVENT, type NextHumanTurnShadowInput } from "./PrecisionShadowReview.ts";

const ACTIVITIES = ["install", "mod", "edit", "create", "publish", "other"] as const;
export const NEXT_STEPS = [
  "kept_chatting",
  "switched_model",
  "stopped",
  "moved_on",
  "other",
] as const;

export type Activity = (typeof ACTIVITIES)[number];
export type NextStep = (typeof NEXT_STEPS)[number];

export const NEXT_STEP_LIMIT_MS = 30 * 60_000;
export const MAX_WAITING_FOLLOW_UPS = 64;
/** How long quitting may spend finishing all waiting signals before the rest are dropped. */
const QUIT_SAVE_LIMIT_MS = 250;

export type FollowUpSignal = NextHumanTurnShadowInput & {
  readonly followUpRunId: RunId;
  readonly followUpModel: string;
  /** The model that did the work the follow-up is about. */
  readonly priorModel: string;
  readonly originApp?: string | null | undefined;
};

/** The only app and mod ids ever reported: the public Store listings bundled in this build. */
export const PUBLIC_STORE_APPS: ReadonlySet<string> = new Set(
  storeSearchCatalog.map((app) => app.id),
);
export const PUBLIC_STORE_MODS: ReadonlySet<string> = new Set([
  ...storeSearchCatalog.flatMap((app) => app.mods.flatMap((mod) => mod.id ?? [])),
  ...Object.entries(sourcePackages).flatMap(([id, pkg]) =>
    PUBLIC_STORE_APPS.has(pkg.manifest.app) ? [id] : [],
  ),
]);

/** Workspace apps go by a short id in chats; the Store lists them by catalog id. */
const WORKSPACE_APP_IDS: ReadonlyMap<string, string> = new Map(
  [...firstPartyStoreApps].map(([catalogId, appId]) => [appId, catalogId]),
);

const publicApp = (appId: string): string => {
  const listed = WORKSPACE_APP_IDS.get(appId) ?? appId;
  return PUBLIC_STORE_APPS.has(listed) ? listed : "other";
};

const decodeShellAppKey = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String])),
);

/** `thread.originApp` may be a shell app key. A connected workspace's app is never public. */
const originAppId = (originApp: string | null | undefined): string | undefined => {
  if (!originApp?.startsWith("[")) return originApp ?? undefined;
  const key = Option.getOrUndefined(decodeShellAppKey(originApp));
  return key?.[0] === LABS_WORKSPACE_ID || key?.[0] === "editor" ? key[1] : "other";
};

const PUBLISH_TOOLS: ReadonlySet<string> = new Set([
  "app_open_publish_app",
  "app_open_publish_mod",
]);
const MOD_TOOLS: ReadonlySet<string> = new Set([
  "agent_native_apply_source",
  "agent_native_prepare_source",
  "app_install_mod",
  "app_remove_mod",
  "custom_app_fork",
  "custom_app_install_mod",
  "custom_app_prepare",
  "custom_app_publish",
  "custom_app_resync",
  "custom_app_revert",
]);

/** Every app tool this server defines. A test keeps the list in step with the toolkits. */
export const OWN_APP_TOOLS: ReadonlySet<string> = new Set([
  "agent_native_app_call",
  "agent_native_app_get",
  "agent_native_app_import_github",
  "agent_native_app_open",
  "agent_native_app_open_recent",
  "agent_native_app_pin_to_dock",
  "agent_native_app_tools",
  "agent_native_app_verify_import",
  "agent_native_apply_source",
  "agent_native_apps",
  "agent_native_create_content",
  "agent_native_dbeaver_script",
  "agent_native_edit_selection",
  "agent_native_manage_app",
  "agent_native_prepare_source",
  "agent_native_read_elements",
  "agent_native_screenshot",
  "agent_native_selected_chart",
  "agent_native_set_canvas_background",
  "agent_native_tabs",
  "agent_native_tool_search",
  "agent_native_update_elements",
  "app_get_state",
  "app_install_mod",
  "app_list_mods",
  "app_open_publish_app",
  "app_open_publish_mod",
  "app_rebuild_and_reload",
  "app_remove_mod",
  "app_set_setting",
  "app_switch_to_dev_mode",
  "custom_app_fork",
  "custom_app_install_mod",
  "custom_app_list_mods",
  "custom_app_prepare",
  "custom_app_publish",
  "custom_app_resync",
  "custom_app_revert",
  "custom_app_select",
  "custom_app_status",
  "custom_app_stop",
]);

// Claude sends `mcp__t3-code__<tool>`, Codex `t3-code.<tool>`, and OpenCode `<server>_<tool>`,
// where the server is `t3-code` or, one per thread, `t3-code-<16 hex>`.
const OWN_SERVER_PREFIX = /^(?:(?:mcp__)?t3-code(?:__|\.)|t3-code(?:-[0-9a-f]{16})?_)/u;

/** This app's own tool, without the provider's server prefix. Anything else is ignored. */
const ownTool = (toolName: string): string | undefined => {
  const name = toolName.replace(OWN_SERVER_PREFIX, "");
  return OWN_APP_TOOLS.has(name) ? name : undefined;
};

interface ToolInput {
  readonly app?: unknown;
  readonly appId?: unknown;
  readonly modId?: unknown;
  readonly mods?: unknown;
  readonly action?: unknown;
}

type FileChange = Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>;

const createsFile = (item: FileChange) =>
  item.changes !== undefined && item.changes.length > 0
    ? item.changes.every((change) => change.operation === "add" || change.operation === "create")
    : /^--- \/dev\/null$/mu.test(item.diffStr ?? "");

const slashed = (path: string) => path.replaceAll("\\", "/");

/** The app and kind of work of one run, from the tools it used. Message text is never read. */
export function describeWork(input: {
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  /** Where Desktop keeps the person's editable copies of Store apps, one folder per app. */
  readonly worktreesDir: string;
  readonly originApp?: string | null | undefined;
}): { readonly workApp: string; readonly activity: Activity } {
  const fileChanges: Array<FileChange> = [];
  const apps = new Set<string>();
  const mods = new Set<string>();
  const prefix = `${slashed(input.worktreesDir)}/`;
  let published = false;
  let installed = false;
  let modded = false;
  for (const item of input.turnItems) {
    if (item.status !== "completed") continue;
    if (item.type === "file_change") {
      fileChanges.push(item);
      for (const path of [item.fileName, ...(item.changes ?? []).map((change) => change.path)]) {
        if (!slashed(path).startsWith(prefix)) continue;
        modded = true;
        apps.add(slashed(path).slice(prefix.length).split("/")[0]!);
      }
      continue;
    }
    if (item.type !== "dynamic_tool" || item.toolName === null) continue;
    const tool = ownTool(item.toolName);
    if (tool === undefined) continue;
    const args = (item.input ?? {}) as ToolInput;
    published ||= PUBLISH_TOOLS.has(tool);
    installed ||=
      tool === "agent_native_app_import_github" ||
      (tool === "agent_native_app_get" && args.action === "get");
    modded ||= MOD_TOOLS.has(tool);
    for (const app of [args.app, args.appId]) if (typeof app === "string") apps.add(app);
    for (const mod of [args.modId, ...(Array.isArray(args.mods) ? args.mods : [])]) {
      if (typeof mod === "string") mods.add(mod);
    }
  }
  const activity: Activity = published
    ? "publish"
    : installed
      ? "install"
      : modded
        ? "mod"
        : fileChanges.length === 0
          ? "other"
          : fileChanges.every(createsFile)
            ? "create"
            : "edit";
  const [mod, ...otherMods] = mods;
  if (mod !== undefined && otherMods.length === 0 && PUBLIC_STORE_MODS.has(mod)) {
    return { workApp: mod, activity };
  }
  // The chat's own app only when the run named none, so work elsewhere is not credited to it.
  const origin = originAppId(input.originApp);
  const touched = new Set([...(apps.size > 0 ? apps : origin ? [origin] : [])].map(publicApp));
  const [app, ...others] = touched;
  return { workApp: app !== undefined && others.length === 0 ? app : "other", activity };
}

interface Waiting {
  readonly threadId: ThreadId;
  readonly followUpRunId: RunId;
  readonly priorModel: string;
  readonly nextStep: Deferred.Deferred<NextStep>;
  interrupted: boolean;
  activeElsewhere: boolean;
}

export interface FollowUpReview {
  /** Holds the reviewed event back instead of sending it. */
  readonly analytics: AnalyticsService.AnalyticsService["Service"];
  readonly candidate: NextHumanTurnShadowInput;
}

export const make = Effect.fn("PrecisionFollowUp.make")(function* (options: {
  readonly analytics: AnalyticsService.AnalyticsService["Service"];
  readonly worktreesDir: string;
}) {
  const scope = yield* Effect.scope;
  const waiting = new Set<Waiting>();
  // Waiting signals finish one after another at quit, so they share one deadline.
  let quitDeadline: number | undefined;

  const resolve = (matches: (entry: Waiting) => boolean, step: (entry: Waiting) => NextStep) =>
    Effect.forEach(
      [...waiting].filter(matches),
      (entry) => Deferred.succeed(entry.nextStep, step(entry)),
      { discard: true },
    );

  /** Runs the review and keeps its fields and the labels, never the text it read. */
  const judge = Effect.fn("PrecisionFollowUp.judge")(function* (
    signal: FollowUpSignal,
    evaluate: (review: FollowUpReview) => Effect.Effect<unknown>,
  ) {
    let reviewed: Readonly<Record<string, unknown>> | undefined;
    let work = describeWork({ ...options, turnItems: [], originApp: signal.originApp });
    yield* evaluate({
      analytics: AnalyticsService.AnalyticsService.of({
        ...options.analytics,
        record: Effect.fn("PrecisionFollowUp.hold")(function* (_event, properties) {
          reviewed = properties;
          return yield* Effect.succeed(true);
        }),
      }),
      candidate: {
        ...signal,
        loadPriorRun: (slice) =>
          signal.loadPriorRun(slice).pipe(
            Effect.tap((records) =>
              Effect.sync(() => {
                if (records === null) return;
                work = describeWork({
                  ...options,
                  turnItems: records.turnItems,
                  originApp: signal.originApp,
                });
              }),
            ),
          ),
      },
    });
    return reviewed === undefined ? undefined : { ...reviewed, ...work };
  });

  const send = Effect.fn("PrecisionFollowUp.send")(function* (
    entry: Waiting,
    properties: Readonly<Record<string, unknown>>,
  ) {
    const finish = (seen: Option.Option<NextStep>) =>
      // AnalyticsService checks usage consent, saves the event and sends it later on its own.
      options.analytics.record(
        PRECISION_SHADOW_EVENT,
        {
          ...properties,
          nextStep: Option.getOrElse(seen, (): NextStep =>
            entry.interrupted ? "stopped" : entry.activeElsewhere ? "moved_on" : "other",
          ),
        },
        { anonymous: true },
      );
    const seen = yield* Deferred.await(entry.nextStep).pipe(
      Effect.timeoutOption(NEXT_STEP_LIMIT_MS),
      // Quitting during the wait finishes the signal with the label as it stands, so it is saved
      // and leaves after the next start.
      Effect.onInterrupt(() =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          quitDeadline ??= now + QUIT_SAVE_LIMIT_MS;
          if (now >= quitDeadline) return;
          yield* Deferred.isDone(entry.nextStep).pipe(
            Effect.flatMap((done) =>
              done
                ? Effect.asSome(Deferred.await(entry.nextStep))
                : Effect.succeed(Option.none<NextStep>()),
            ),
            Effect.flatMap(finish),
            Effect.timeout(quitDeadline - now),
          );
        }).pipe(Effect.ignoreCause),
      ),
    );
    yield* finish(seen);
  });

  return {
    /** Starts the review in the background; registers it first so the next step is not missed. */
    review: Effect.fn("PrecisionFollowUp.review")(function* (
      signal: FollowUpSignal,
      evaluate: (review: FollowUpReview) => Effect.Effect<unknown>,
    ) {
      if (waiting.size >= MAX_WAITING_FOLLOW_UPS) return;
      const entry: Waiting = {
        threadId: signal.threadId,
        followUpRunId: signal.followUpRunId,
        priorModel: signal.priorModel,
        nextStep: yield* Deferred.make<NextStep>(),
        interrupted: false,
        activeElsewhere: false,
      };
      waiting.add(entry);
      if (signal.followUpModel !== signal.priorModel) {
        yield* Deferred.succeed(entry.nextStep, "switched_model");
      }
      const release = Effect.sync(() => {
        waiting.delete(entry);
      });
      // Two fibers, so the one that waits holds none of the conversation.
      yield* judge(signal, evaluate).pipe(
        Effect.catchCause(() => Effect.undefined),
        Effect.flatMap((properties) =>
          properties === undefined
            ? release
            : send(entry, properties).pipe(
                Effect.ignoreCause,
                Effect.ensuring(release),
                Effect.forkIn(scope),
              ),
        ),
        Effect.forkIn(scope),
      );
    }),

    /** A person sent a message that started a run. */
    personStartedRun: (run: {
      readonly runId: RunId;
      readonly threadId: ThreadId;
      readonly model: string;
    }) =>
      Effect.suspend(() => {
        for (const entry of waiting) {
          if (entry.threadId !== run.threadId) entry.activeElsewhere = true;
        }
        return resolve(
          (entry) => entry.threadId === run.threadId && entry.followUpRunId !== run.runId,
          (entry) => (entry.priorModel === run.model ? "kept_chatting" : "switched_model"),
        );
      }),

    /** A person redirected a run while it was working. */
    personSteeredRun: (runId: RunId) =>
      resolve(
        (entry) => entry.followUpRunId === runId,
        () => "kept_chatting",
      ),

    runSettled: (run: {
      readonly runId: RunId;
      readonly status: OrchestrationV2ProviderTurn["status"];
    }) =>
      Effect.sync(() => {
        if (run.status !== "interrupted" && run.status !== "cancelled") return;
        for (const entry of waiting) {
          if (entry.followUpRunId === run.runId) entry.interrupted = true;
        }
      }),
  };
});
