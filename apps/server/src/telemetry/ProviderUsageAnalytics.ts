/**
 * Provider token reporting: one `provider.turn.completed` per provider turn and one
 * `provider.request.completed` per run, built from the same turns so each counts once.
 *
 * @module ProviderUsageAnalytics
 */
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ORCHESTRATION_V2_SIGN_IN_REFUSED_FAILURE_CODE } from "@t3tools/contracts/orchestrationV2";
import type {
  OrchestrationV2ProviderFailure,
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RunAttempt,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  getModelSelectionBooleanOptionValue,
  getModelSelectionStringOptionValue,
} from "@t3tools/shared/model";
import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import {
  PrecisionShadowTracker,
  evaluateAndRecordPrecisionShadow,
  isPrecisionShadowBuildEnabled,
  type ShadowItemMetadata,
} from "./PrecisionShadowReview.ts";
import * as PrecisionModelRunner from "./PrecisionModelRunner.ts";
import * as PrecisionFollowUp from "./PrecisionFollowUp.ts";
import { PROVIDER_PROCESS_EXIT_CODES } from "@t3tools/provider-core/server/failure";
import { scrubModelId } from "@t3tools/shared/telemetryScrub";
import type { ToolCountField } from "./eventProjection.ts";
import { modelLabel, providerAuthKind } from "./ProviderDimensions.ts";

// Bump when a field changes meaning, so reports can split old and new rows.
const REPORT_VERSION = 2;

/**
 * Where the run's starting message came from. Most turns start without a
 * person (provider continuations, agent sends, delegated subagents), so
 * reports need this to tell user turns apart.
 */
export interface ProviderTurnOrigin {
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
  readonly scheduled: boolean;
  readonly subagent: boolean;
}

/** What started this provider turn inside its run. */
export type ProviderTurnSegment =
  | OrchestrationV2RunAttempt["reason"]
  | "continuation"
  | "native_child";

export interface ProviderTurnAnalyticsContext {
  readonly runId?: RunId;
  /** Binds items to the run's own thread; never reported. */
  readonly threadId?: ThreadId;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  readonly origin?: ProviderTurnOrigin;
  readonly segment?: ProviderTurnSegment;
  readonly restartContinuation?: boolean;
}

export function replyFailureReason(failure: OrchestrationV2ProviderFailure, rateLimited = false) {
  const { code, message } = failure;
  if (code === ORCHESTRATION_V2_SIGN_IN_REFUSED_FAILURE_CODE) return "auth_expired";
  if (rateLimited || failure.class === "usage_limit" || code === "api_error_429")
    return "rate_limit";
  if (
    code === "process_exited_nonzero" ||
    code === "process_killed_by_signal" ||
    /\b(?:process exited|exit code)\b/i.test(message)
  )
    return "process_exit";
  if (/\b(?:timeout|timed out|ETIMEDOUT)\b/i.test(message)) return "timeout";
  if (
    failure.class === "transport_error" ||
    /\b(?:ENOTFOUND|ECONNRESET|ECONNREFUSED|network error|fetch failed)\b/i.test(message)
  )
    return "network";
  if (failure.class === "permission_error" || code === "api_error_403") return "permission";
  return "unknown";
}

type ReplyFailureReason = ReturnType<typeof replyFailureReason>;

export interface ProviderTurnReport {
  readonly failureReason?: ReplyFailureReason;
  readonly driver: string;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly context?: ProviderTurnAnalyticsContext;
  /** Time to the turn's first output of any kind: reasoning, a plan or text. */
  readonly ttftMs?: number;
  /** Tool calls the turn made, by kind. Full only: `eventProjection.ts` drops them at Minimal. */
  readonly toolCounts?: Readonly<Partial<Record<ToolCountField, number>>>;
  /** Generic tool calls the turn made, by a key from the closed list in `toolNames.ts`. Full only. */
  readonly toolNameCounts?: Readonly<Record<string, number>>;
}

export interface RunSettledReport {
  readonly failureReason?: ReplyFailureReason;
  readonly runId: RunId;
  readonly status: OrchestrationV2ProviderTurn["status"];
  readonly completedAt: DateTime.Utc;
  // Run-owned children were still open when the run settled; their later turns are not added.
  readonly childrenRunning: boolean;
  /** The closed failure class of a failed run. */
  readonly failureClass?: string;
  /** Read only to tell a provider process exit apart. Never sent. */
  readonly failureCode?: string | null;
}

/** One stored turn item, reduced to what binding and classifying it needs. Never reported. */
export interface TurnItemObservation {
  /** The thread whose provider stream carried the item. */
  readonly threadId: ThreadId;
  /** The run whose provider stream carried the item. */
  readonly deliveredRunId: RunId | undefined;
  readonly item: {
    readonly id: string;
    readonly type: string;
    readonly runId: RunId | null;
    readonly threadId: ThreadId;
  };
  /** Closed non-content status flags for precision shadow eligibility; never reported. */
  readonly shadow?: ShadowItemMetadata;
}

type Properties = Readonly<Record<string, unknown>>;
/** Maps a driver's native model id to the name analytics reports. */
export type ModelLabeler = (driver: string, model: string) => string;

const TERMINAL_STATUSES: ReadonlySet<OrchestrationV2ProviderTurn["status"]> = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
]);

/**
 * Whether an item shows tool activity. Exhaustive, so a new item type fails the build until
 * classified. Ambiguous items may come from a tool call, so they keep a request unknown.
 */
const ITEM_TOOL_EVIDENCE: Record<
  OrchestrationV2TurnItem["type"],
  "tool" | "passive" | "ambiguous"
> = {
  dynamic_tool: "tool",
  command_execution: "tool",
  file_change: "tool",
  file_search: "tool",
  web_search: "tool",
  subagent: "tool",
  approval_request: "tool",
  user_message: "passive",
  assistant_message: "passive",
  reasoning: "passive",
  checkpoint: "passive",
  compaction: "passive",
  system_notice: "passive",
  error: "passive",
  run_interrupt_request: "passive",
  run_interrupt_result: "passive",
  user_input_request: "ambiguous",
  proposed_plan: "ambiguous",
  todo_list: "ambiguous",
  notification: "ambiguous",
  handoff: "ambiguous",
  fork: "ambiguous",
  thread_created: "ambiguous",
  handoff_request: "ambiguous",
  feedback_request: "ambiguous",
  secret_request: "ambiguous",
  link_request: "ambiguous",
};

function itemToolEvidence(type: string): "tool" | "passive" | "ambiguous" {
  return Object.hasOwn(ITEM_TOOL_EVIDENCE, type)
    ? ITEM_TOOL_EVIDENCE[type as OrchestrationV2TurnItem["type"]]
    : "ambiguous";
}

/**
 * Drivers whose adapter turns every tool call into a tool-type item, so a quiet request really
 * called none. Claude qualifies, unknown tool names included. Codex does not: it drops collab
 * calls other than spawn. Add a driver only with a test showing each tool call as an item.
 */
const TOOL_ITEM_COVERED_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent"]);

/** Enough distinct tool items to reach the top bucket; more would only cost memory. */
const TOOL_ITEM_CAP = 6;

const REPORTED_EFFORTS: ReadonlySet<string> = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultrathink",
  "ultracode",
  "brutal",
]);

const defined = (entries: Properties): Properties =>
  Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));

// OpenCode names its effort option `variant`, and variants can be user-defined.
function selectedEffort(selection: ModelSelection): string | undefined {
  const effort =
    getModelSelectionStringOptionValue(selection, "reasoningEffort") ??
    getModelSelectionStringOptionValue(selection, "effort") ??
    getModelSelectionStringOptionValue(selection, "variant");
  return effort !== undefined && REPORTED_EFFORTS.has(effort) ? effort : undefined;
}

// Codex sends a tier id (its "fast" config shows up as "priority"); Claude has a fastMode toggle.
const REPORTED_SERVICE_TIERS: ReadonlyMap<string, string> = new Map([
  ["default", "standard"],
  ["flex", "flex"],
  ["fast", "fast"],
  ["priority", "fast"],
  ["ultrafast", "ultrafast"],
]);

function selectedServiceTier(selection: ModelSelection): string | undefined {
  const tier = getModelSelectionStringOptionValue(selection, "serviceTier");
  if (tier !== undefined) return REPORTED_SERVICE_TIERS.get(tier);
  const fastMode = getModelSelectionBooleanOptionValue(selection, "fastMode");
  return fastMode === undefined ? undefined : fastMode ? "fast" : "standard";
}

/**
 * Confirmed models across counted work. Unknown when any piece of work has no
 * reported model, unless two distinct models were already seen.
 */
function modelObservation(
  models: ReadonlyArray<ReadonlyArray<string> | undefined>,
  label: (model: string) => string,
): Properties {
  const distinct = new Set(models.flatMap((entry) => entry ?? []));
  if (distinct.size > 1) return { mixedModels: true };
  if (distinct.size === 0 || models.some((entry) => entry === undefined || entry.length === 0)) {
    return {};
  }
  const observed = [...distinct][0]!;
  return defined({
    mixedModels: false,
    observedModel: label(observed),
    observedRawModel: scrubModelId(observed),
  });
}

function selectionProperties(
  context: ProviderTurnAnalyticsContext | undefined,
  label: (model: string) => string,
) {
  const selection = context?.modelSelection;
  return defined({
    model: selection === undefined ? undefined : label(selection.model),
    // Full only, like every raw model: `eventProjection.ts` drops it at Minimal.
    rawModel: selection === undefined ? undefined : scrubModelId(selection.model),
    effort: selection === undefined ? undefined : selectedEffort(selection),
    serviceTier: selection === undefined ? undefined : selectedServiceTier(selection),
    runtimeMode: context?.runtimeMode,
    interactionMode: context?.interactionMode,
    ...context?.origin,
  });
}

function childKind(context: ProviderTurnAnalyticsContext | undefined) {
  if (context?.segment === "native_child") return "native";
  return context?.origin?.subagent === true ? "t3" : undefined;
}

function counters(usage: TurnTokenUsage | undefined): Properties {
  return defined({
    inputTokens: usage?.inputTokens,
    cachedInputTokens: usage?.cachedInputTokens,
    cacheCreationTokens: usage?.cacheCreationTokens,
    outputTokens: usage?.outputTokens,
    reasoningTokens: usage?.reasoningTokens,
  });
}

export function providerTurnProperties(
  report: ProviderTurnReport,
  labeler: ModelLabeler,
): Properties {
  const { providerTurn, context } = report;
  const usage = providerTurn.turnTokenUsage;
  const label = (model: string) => labeler(report.driver, model);
  return defined({
    reportVersion: REPORT_VERSION,
    provider: report.driver,
    terminalStatus: providerTurn.status,
    failureReason:
      providerTurn.status === "failed" ? (report.failureReason ?? "unknown") : undefined,
    usageStatus: usage?.usageStatus ?? "unavailable",
    usageScope: usage?.usageScope ?? "main_agent",
    usageReported: usage !== undefined,
    hasSubagents: usage?.hasSubagents,
    ...counters(usage),
    localCommand: usage?.localCommand === true ? true : undefined,
    otherInputTokens: usage?.otherUsage?.inputTokens,
    otherOutputTokens: usage?.otherUsage?.outputTokens,
    ...selectionProperties(context, label),
    ...modelObservation([usage?.models], label),
    segment: context?.segment,
    childKind: childKind(context),
    ttftMs: report.ttftMs,
    ...report.toolCounts,
    toolNameCounts: report.toolNameCounts,
    durationMs:
      providerTurn.startedAt && providerTurn.completedAt
        ? Math.max(
            0,
            DateTime.toEpochMillis(providerTurn.completedAt) -
              DateTime.toEpochMillis(providerTurn.startedAt),
          )
        : undefined,
  });
}

/** How the request reached the provider; only `user` counts as a person asking. */
function requestKind(origin: ProviderTurnOrigin | undefined) {
  if (origin === undefined) return "unknown";
  if (origin.scheduled) return "scheduled";
  if (origin.subagent) return "t3_child";
  if (origin.createdBy === "user") return "user";
  if (origin.creationSource === "provider") return "provider_continuation";
  return origin.createdBy;
}

function sumOf(
  usages: ReadonlyArray<TurnTokenUsage>,
  field:
    | "inputTokens"
    | "cachedInputTokens"
    | "cacheCreationTokens"
    | "outputTokens"
    | "reasoningTokens",
  requireAll: boolean,
): number | undefined {
  const values = usages.map((usage) => usage[field]);
  const known = values.filter((value) => value !== undefined);
  if (known.length === 0 || (requireAll && known.length < values.length)) return undefined;
  return known.reduce((sum, value) => sum + value, 0);
}

/** complete only when every turn is complete; partial when any turn has counts. */
function combinedStatus(usages: ReadonlyArray<TurnTokenUsage | undefined>) {
  if (usages.length > 0 && usages.every((usage) => usage?.usageStatus === "complete")) {
    return "complete";
  }
  return usages.some(
    (usage) => usage?.inputTokens !== undefined || usage?.outputTokens !== undefined,
  )
    ? "partial"
    : "unavailable";
}

interface RequestTurn {
  readonly child: boolean;
  readonly segment: ProviderTurnSegment | undefined;
  readonly providerTurn: OrchestrationV2ProviderTurn;
}

interface RequestEntry {
  driver: string | undefined;
  context: ProviderTurnAnalyticsContext | undefined;
  readonly lifecycleObserved: boolean;
  readonly turns: Map<string, RequestTurn>;
  /** Tool item ids seen for this run only, capped; discarded at settle. */
  readonly toolItemIds: Set<string>;
  /** An item of this run could not be classified or bound, so a quiet run proves nothing. */
  observationGap: boolean;
}

type ToolActivity = "none" | "observed" | "unknown";

function newEntry(
  driver: string | undefined,
  context: ProviderTurnAnalyticsContext | undefined,
  lifecycleObserved: boolean,
): RequestEntry {
  return {
    driver,
    context,
    lifecycleObserved,
    turns: new Map(),
    toolItemIds: new Set(),
    observationGap: false,
  };
}

const MAX_TRACKED_RUNS = 2048;

/**
 * Collects terminal provider turns per run in this process. A replayed turn
 * replaces its earlier copy, a settled run ignores late turns, and a run whose
 * initial attempt started before this process reports `lifecycleObserved: false`.
 */
export class RequestUsageLedger {
  private readonly open = new Map<RunId, RequestEntry>();
  private readonly settled = new Set<RunId>();
  // Runs whose items arrived with no open entry: inherited work, or a start this process missed.
  private readonly itemsBeforeStart = new Set<RunId>();

  start(runId: RunId, driver: string, context: ProviderTurnAnalyticsContext): void {
    if (this.settled.has(runId) || this.open.has(runId)) return;
    // A restart continuation carries on a run whose earlier turns this process never saw.
    const lifecycleObserved =
      context.restartContinuation !== true && !this.itemsBeforeStart.delete(runId);
    this.open.set(runId, newEntry(driver, context, lifecycleObserved));
    evictOldest(this.open);
  }

  /**
   * Notes one stored turn item against the run that owns it. Binding is by the item's own run and
   * thread, never by the stream it arrived on, so an inherited background item or a native
   * child's item cannot reach another request.
   */
  observeItem(observation: TurnItemObservation): void {
    const { item } = observation;
    if (item.threadId !== observation.threadId) return;
    if (item.runId === null) {
      const delivered =
        observation.deliveredRunId === undefined
          ? undefined
          : this.open.get(observation.deliveredRunId);
      if (delivered !== undefined) delivered.observationGap = true;
      return;
    }
    if (this.settled.has(item.runId)) return;
    const entry = this.open.get(item.runId);
    if (entry === undefined) {
      this.itemsBeforeStart.add(item.runId);
      evictOldest(this.itemsBeforeStart);
      return;
    }
    const boundThread = entry.context?.threadId;
    if (boundThread !== undefined && boundThread !== item.threadId) {
      entry.observationGap = true;
      return;
    }
    const evidence = itemToolEvidence(item.type);
    if (evidence === "ambiguous") entry.observationGap = true;
    if (evidence === "tool" && entry.toolItemIds.size < TOOL_ITEM_CAP) {
      entry.toolItemIds.add(item.id);
    }
  }

  add(report: ProviderTurnReport): void {
    const runId = report.context?.runId;
    if (runId === undefined || this.settled.has(runId)) return;
    if (!TERMINAL_STATUSES.has(report.providerTurn.status)) return;
    let entry = this.open.get(runId);
    if (entry === undefined) {
      entry = newEntry(undefined, undefined, false);
      this.open.set(runId, entry);
      evictOldest(this.open);
    }
    const child = report.context?.segment === "native_child";
    if (!child) {
      entry.driver ??= report.driver;
      entry.context ??= report.context;
    }
    entry.turns.set(String(report.providerTurn.id), {
      child,
      segment: report.context?.segment,
      providerTurn: report.providerTurn,
    });
  }

  /** The open run's driver and context, read before `settle` closes it. */
  peek(runId: RunId) {
    const entry = this.open.get(runId);
    return { driver: entry?.driver, context: entry?.context };
  }

  settle(report: RunSettledReport, labeler: ModelLabeler): Properties | undefined {
    if (this.settled.has(report.runId)) return undefined;
    this.settled.add(report.runId);
    evictOldest(this.settled);
    const entry =
      this.open.get(report.runId) ??
      (report.status === "failed" && report.failureReason
        ? newEntry(undefined, undefined, false)
        : undefined);
    this.open.delete(report.runId);
    this.itemsBeforeStart.delete(report.runId);
    if (entry === undefined) return undefined;
    const provider = entry.driver ?? "unknown";
    const label = (model: string) => labeler(provider, model);

    const turns = [...entry.turns.values()];
    const root = turns.filter((turn) => !turn.child);
    const children = turns.filter((turn) => turn.child);
    const rootUsage = root.map((turn) => turn.providerTurn.turnTokenUsage);
    const childUsage = children.map((turn) => turn.providerTurn.turnTokenUsage);
    const { lifecycleObserved } = entry;
    const measuredRoot = rootUsage.filter((usage) => usage !== undefined);
    const status = combinedStatus(rootUsage);
    const rootComplete = status === "complete";
    const otherUsage = measuredRoot.map((usage) => usage.otherUsage);
    const allOtherKnown = otherUsage.length > 0 && otherUsage.every((usage) => usage !== undefined);
    const anyRootSubagents = measuredRoot.some((usage) => usage.hasSubagents);
    const measuredChildren = childUsage.filter((usage) => usage !== undefined);
    const childStatus =
      children.length === 0 && !anyRootSubagents && !report.childrenRunning
        ? "none"
        : children.length === 0
          ? "unavailable"
          : report.childrenRunning && combinedStatus(childUsage) === "complete"
            ? "partial"
            : combinedStatus(childUsage);
    const startedAt = turns
      .map((turn) => turn.providerTurn.startedAt)
      .filter((value) => value !== null)
      .map(DateTime.toEpochMillis);

    return defined({
      reportVersion: REPORT_VERSION,
      provider,
      requestKind: requestKind(entry.context?.origin),
      restartContinuation: entry.context?.restartContinuation === true ? true : undefined,
      terminalStatus: report.status,
      failureReason: report.status === "failed" ? (report.failureReason ?? "unknown") : undefined,
      lifecycleObserved,
      ...selectionProperties(entry.context, label),
      providerTurns: root.length,
      continuations: root.filter((turn) => turn.segment === "continuation").length,
      steeringRestarts: root.filter((turn) => turn.segment === "steering_restart").length,
      usageStatus: lifecycleObserved || status === "unavailable" ? status : "partial",
      inputTokens: sumOf(measuredRoot, "inputTokens", rootComplete),
      cachedInputTokens: sumOf(measuredRoot, "cachedInputTokens", true),
      cacheCreationTokens: sumOf(measuredRoot, "cacheCreationTokens", true),
      outputTokens: sumOf(measuredRoot, "outputTokens", rootComplete),
      reasoningTokens: sumOf(measuredRoot, "reasoningTokens", true),
      localCommand: measuredRoot.some((usage) => usage.localCommand === true) ? true : undefined,
      otherInputTokens: allOtherKnown
        ? otherUsage.reduce((sum, usage) => sum + (usage?.inputTokens ?? 0), 0)
        : undefined,
      otherOutputTokens: allOtherKnown
        ? otherUsage.reduce((sum, usage) => sum + (usage?.outputTokens ?? 0), 0)
        : undefined,
      nativeChildTurns: children.length,
      childUsageStatus: childStatus,
      childInputTokens: sumOf(measuredChildren, "inputTokens", false),
      childOutputTokens: sumOf(measuredChildren, "outputTokens", false),
      childrenRunning: report.childrenRunning ? true : undefined,
      ...toolActivityProperties(entry, {
        provider,
        status: report.status,
        childrenRunning: report.childrenRunning,
        completedRootTurns: root.filter((turn) => turn.providerTurn.status === "completed").length,
        childTurns: children.length,
        delegated: anyRootSubagents,
        localCommand: measuredRoot.some((usage) => usage.localCommand === true),
      }),
      ...modelObservation(
        [...rootUsage, ...childUsage].map((usage) => usage?.models),
        label,
      ),
      durationMs:
        startedAt.length === 0
          ? undefined
          : Math.max(0, DateTime.toEpochMillis(report.completedAt) - Math.min(...startedAt)),
    });
  }
}

/**
 * Tool activity from structured turn items alone. `none` is positive evidence of zero: seen from
 * the start, completed, covered driver, every item classified. Anything unprovable is `unknown`.
 */
function toolActivityProperties(
  entry: RequestEntry,
  run: {
    readonly provider: string;
    readonly status: OrchestrationV2ProviderTurn["status"];
    readonly childrenRunning: boolean;
    readonly completedRootTurns: number;
    readonly childTurns: number;
    readonly delegated: boolean;
    readonly localCommand: boolean;
  },
): Properties {
  const seen = entry.toolItemIds.size;
  if (seen > 0) {
    const toolItems = seen === 1 ? "one" : seen < TOOL_ITEM_CAP ? "few" : "many";
    return { toolActivity: "observed" satisfies ToolActivity, toolItems };
  }
  const provable =
    entry.lifecycleObserved &&
    !entry.observationGap &&
    TOOL_ITEM_COVERED_DRIVERS.has(run.provider) &&
    run.status === "completed" &&
    run.completedRootTurns > 0 &&
    !run.childrenRunning &&
    run.childTurns === 0 &&
    !run.delegated &&
    !run.localCommand;
  return { toolActivity: (provable ? "none" : "unknown") satisfies ToolActivity };
}

function evictOldest(collection: Map<RunId, unknown> | Set<RunId>) {
  if (collection.size <= MAX_TRACKED_RUNS) return;
  const oldest = collection.keys().next().value;
  if (oldest !== undefined) collection.delete(oldest);
}

export class ProviderTurnAnalytics extends Context.Reference<{
  readonly runStarted: (input: {
    readonly runId: RunId;
    readonly driver: string;
    readonly context: ProviderTurnAnalyticsContext;
  }) => Effect.Effect<void>;
  readonly turnCompleted: (report: ProviderTurnReport) => Effect.Effect<void>;
  readonly turnItemObserved: (observation: TurnItemObservation) => Effect.Effect<void>;
  readonly runSettled: (report: RunSettledReport) => Effect.Effect<void>;
  readonly nextHumanTurnStarted: (
    prepare: () => PrecisionFollowUp.FollowUpSignal | undefined,
  ) => Effect.Effect<void>;
}>("t3/telemetry/ProviderTurnAnalytics", {
  defaultValue: () => ({
    runStarted: () => Effect.void,
    turnCompleted: () => Effect.void,
    turnItemObserved: () => Effect.void,
    runSettled: () => Effect.void,
    nextHumanTurnStarted: () => Effect.void,
  }),
}) {}

export const make = Effect.fn("ProviderTurnAnalytics.make")(function* (options?: {
  readonly buildOrigin?: ServerConfig.BuildOrigin;
  readonly precisionModel?: PrecisionModelRunner.PrecisionModel;
}) {
  const analytics = yield* AnalyticsService.AnalyticsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const buildOrigin = options?.buildOrigin ?? ServerConfig.buildOrigin;
  const shadowEnabled = isPrecisionShadowBuildEnabled(serverConfig.mode, buildOrigin);
  const ledger = new RequestUsageLedger();
  const shadowTracker = shadowEnabled ? new PrecisionShadowTracker() : null;
  const precisionModel = shadowEnabled
    ? (options?.precisionModel ?? (yield* PrecisionModelRunner.make()))
    : null;
  const followUps = shadowEnabled
    ? yield* PrecisionFollowUp.make({
        analytics,
        worktreesDir: `${serverConfig.baseDir}/custom-apps/worktrees`,
      })
    : null;
  const labeler = Effect.map(
    registry.getProviders,
    (providers): ModelLabeler =>
      (driver, model) =>
        modelLabel(providers, driver, model),
  );
  const fullProperties = Effect.fn("ProviderTurnAnalytics.fullProperties")(function* (
    context: ProviderTurnAnalyticsContext | undefined,
  ) {
    if (context === undefined || (yield* analytics.status).effectiveTier !== "full") return {};
    const provider = (yield* registry.getProviders).find(
      (candidate) => candidate.instanceId === context.modelSelection.instanceId,
    );
    return defined({
      providerAuthKind: provider && providerAuthKind(provider),
      providerCliVersion: provider?.version ?? undefined,
    });
  });
  return {
    runStarted: Effect.fn("ProviderTurnAnalytics.runStarted")(function* (input) {
      ledger.start(input.runId, input.driver, input.context);
      if (!shadowTracker || !(yield* analytics.isEnabled)) return;
      const { origin, threadId, restartContinuation } = input.context;
      const humanOrigin =
        origin?.createdBy === "user" &&
        !origin.scheduled &&
        !origin.subagent &&
        (origin.creationSource === "web" || origin.creationSource === "mobile");
      shadowTracker.start({
        runId: input.runId,
        threadId,
        humanOrigin,
        restartContinuation: restartContinuation === true,
      });
      if (humanOrigin && restartContinuation !== true && threadId !== undefined) {
        yield* (
          followUps?.personStartedRun({
            runId: input.runId,
            threadId,
            model: input.context.modelSelection.model,
          }) ?? Effect.void
        );
      }
    }),
    turnCompleted: Effect.fn("ProviderTurnAnalytics.turnCompleted")(function* (report) {
      ledger.add(report);
      if (shadowTracker !== null) {
        shadowTracker.observeTurn({
          runId: report.context?.runId,
          segment: report.context?.segment,
          providerTurn: report.providerTurn,
        });
      }
      const { runId, segment } = report.context ?? {};
      if (followUps !== null && runId !== undefined && segment === "steering_restart") {
        yield* followUps.personSteeredRun(runId);
      }
      yield* analytics.record("provider.turn.completed", {
        ...providerTurnProperties(report, yield* labeler),
        ...(yield* fullProperties(report.context)),
      });
    }),
    turnItemObserved: Effect.fn("ProviderTurnAnalytics.turnItemObserved")((observation) =>
      Effect.sync(() => {
        ledger.observeItem(observation);
        if (shadowTracker !== null) {
          shadowTracker.observeItem(observation);
        }
      }),
    ),
    runSettled: Effect.fn("ProviderTurnAnalytics.runSettled")(function* (report) {
      const { driver, context } = ledger.peek(report.runId);
      const properties = ledger.settle(report, yield* labeler);
      if (shadowTracker !== null) {
        shadowTracker.settle(report);
      }
      if (followUps !== null) yield* followUps.runSettled(report);
      if (properties === undefined) return;
      yield* analytics.record("provider.request.completed", {
        ...properties,
        ...(yield* fullProperties(context)),
      });
      if (report.status === "failed") {
        if (PROVIDER_PROCESS_EXIT_CODES.has(report.failureCode ?? "")) {
          yield* analytics.record("provider.session.crashed", {
            provider: driver ?? "unknown",
          });
        }
        yield* analytics.recordError({
          runtime: "server",
          source: "provider.run",
          errorTag: report.failureClass ?? "ProviderRunFailed",
          provider: driver,
          rawModel: context?.modelSelection.model,
        });
      }
    }),
    nextHumanTurnStarted: Effect.fn("ProviderTurnAnalytics.nextHumanTurnStarted")(
      function* (prepare) {
        if (!precisionModel || !followUps || !shadowTracker?.hasCandidates()) return;
        if (!(yield* analytics.isEnabled)) return;
        const input = prepare();
        const prior = input && shadowTracker.takeEligiblePriorRun(input.priorRunId, input.threadId);
        if (!input || !prior) return;
        // Guarded best-effort background read so shadow classification never impacts chat.
        yield* followUps.review(input, (review) =>
          evaluateAndRecordPrecisionShadow({
            serverMode: serverConfig.mode,
            buildOrigin,
            analytics: review.analytics,
            model: precisionModel,
            slice: prior.slice,
            hadFailedStep: prior.hadFailedStep,
            candidate: review.candidate,
          }),
        );
      },
    ),
  };
});

export const layer = Layer.effect(ProviderTurnAnalytics, make());
