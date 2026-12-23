/** Offline precision shadow review for team-dmg Desktop (bounded marker, no retained content). */
import type {
  MessageId,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2TurnItem,
  OrchestrationV2UserMessageInputIntent,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { reportsAppChange } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as ServerConfig from "../config.ts";
import { isSlashCommandMessage } from "../orchestration-v2/ContextHandoffDelivery.ts";
import type * as AnalyticsService from "./AnalyticsService.ts";
import type { PrecisionModel } from "./PrecisionModelRunner.ts";
import {
  PRECISION_REVIEW_MODEL_VERSION,
  detectEnglishLanguage,
  guardPrecisionSuggestion,
  isValidPrecisionReviewTriple,
  suggestPrecisionReview,
  type PrecisionReviewOutcome,
  type PrecisionReviewTriple,
} from "./PrecisionReviewClassifier.ts";

export const PRECISION_SHADOW_EVENT = "desktop.precision_review.shadow" as const;
/** What the reviewed run did. A run that did both counts once, as `file_change`. */
export type PrecisionShadowSlice = "file_change" | "app_action";

export type PrecisionShadowEventProperties = {
  readonly outcome: PrecisionReviewOutcome;
  readonly slice: PrecisionShadowSlice;
  /** The bundled model's version, or the linear classifier's when it did the scoring. */
  readonly modelVersion: string;
  /** Whether a command, tool call or file edit in the reviewed run failed. Never which or why. */
  readonly hadFailedStep: boolean;
};

export interface ShadowItemMetadata {
  readonly status: OrchestrationV2TurnItem["status"];
  readonly hasParentItem: boolean;
  readonly nonExecuted: boolean;
  readonly commandFailed?: boolean;
  /** Set when a failed step's result may be a refusal, so it cannot count as an ordinary failure. */
  readonly mayBeRefusal?: true;
  readonly knownStructuredTool?: boolean;
  /** Set when this call changed something in a Store app. */
  readonly changedApp?: true;
  readonly userInputIntent?: OrchestrationV2UserMessageInputIntent;
}

export interface PriorRunRecordsSnapshot {
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}

export interface NextHumanTurnShadowInput {
  readonly threadId: ThreadId;
  readonly priorRunId: RunId;
  readonly priorUserMessageId: MessageId;
  readonly nextMessageText: string;
  readonly loadPriorRun: (
    slice: PrecisionShadowSlice,
  ) => Effect.Effect<PriorRunRecordsSnapshot | null>;
}

const MAX_OPEN_RUNS = 2048;
const MAX_ELIGIBLE_RUNS = 512;
const MAX_EVALUATED_RUNS = 2048;
const MAX_TRACKED_ITEMS_PER_RUN = 64;

// Structured Agent-Native action tools already report explicit TaskOutcome states, so runs that
// invoke them are excluded, except for APP_TOOLS in the `app_action` slice.
const KNOWN_STRUCTURED_OUTCOME_TOOLS: ReadonlySet<string> = new Set([
  "agent_native_app_get",
  "app_install_mod",
  "app_remove_mod",
  "agent_native_apply_source",
  "agent_native_prepare_source",
  "app_switch_to_dev_mode",
  "store_find_apps",
  "app_open_publish_mod",
  "app_open_publish_app",
  "app_set_setting",
]);

// Tools that work inside a Store app.
const APP_TOOLS: ReadonlySet<string> = new Set([
  "agent_native_app_call",
  "agent_native_app_open",
  "agent_native_app_open_recent",
  "agent_native_create_content",
  "agent_native_edit_selection",
  "agent_native_update_elements",
  "agent_native_set_canvas_background",
]);

const DISQUALIFYING_ITEM_TYPES: ReadonlySet<string> = new Set([
  "error",
  "subagent",
  "user_input_request",
  "secret_request",
  "link_request",
  "handoff_request",
  "feedback_request",
  "run_interrupt_request",
  "run_interrupt_result",
  "proposed_plan",
  "handoff",
  "fork",
  "thread_created",
  "notification",
]);

const NON_EDIT_TOOL_TYPES: ReadonlySet<string> = new Set([
  "command_execution",
  "dynamic_tool",
  "file_search",
  "web_search",
  "approval_request",
]);

const PASSIVE_ITEM_TYPES: ReadonlySet<string> = new Set([
  "user_message",
  "assistant_message",
  "reasoning",
  "checkpoint",
  "compaction",
  "system_notice",
  "todo_list",
]);

type DynamicToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

// What a failed step's result says when it was refused rather than run: Claude Code's own refusal
// and this app's denials. A failure that says one of these never counts as an ordinary failure.
const REFUSAL_TEXTS: ReadonlyArray<string> = [
  "The user doesn't want to proceed",
  "declined this tool call",
  "declined tool execution",
  "cancelled tool execution",
  "the user did not reject it",
  "requires approval in Plan mode",
  "has no active turn for this tool request",
];

function resultText(item: OrchestrationV2TurnItem): string | undefined {
  switch (item.type) {
    case "command_execution":
      return item.output;
    case "file_change":
      return item.diffStr;
    case "dynamic_tool":
      if (item.output === undefined || typeof item.output === "string") return item.output;
      try {
        return JSON.stringify(item.output);
      } catch {
        return undefined;
      }
    case "web_search":
      return item.results === undefined ? undefined : JSON.stringify(item.results);
    default:
      return undefined;
  }
}

/** A failed step whose result was withheld or reads as a refusal: it may not have run. */
function failureMayBeRefusal(item: OrchestrationV2TurnItem): boolean {
  if (item.status !== "failed") return false;
  if ("outputOmitted" in item && item.outputOmitted === true) return true;
  const text = resultText(item);
  return text !== undefined && REFUSAL_TEXTS.some((refusal) => text.includes(refusal));
}

/** The bare tool name: Claude stores `mcp__t3-code__tool` and Codex `t3-code.tool`. */
function bareToolName(toolName: string | null): string {
  return (toolName ?? "").trim().replace(/^.*(?:__|\.)/, "");
}

function changedStoreApp(item: DynamicToolItem): boolean {
  return (
    item.status === "completed" &&
    APP_TOOLS.has(bareToolName(item.toolName)) &&
    reportsAppChange(item.output)
  );
}

/** True only when a completed `file_change` carries an actual non-empty file edit. */
export function hasActualFileChange(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>,
): boolean {
  if (item.status !== "completed" || item.toolNonExecutionKind !== undefined) return false;
  if ((item.additions ?? 0) > 0 || (item.deletions ?? 0) > 0) return true;
  if (item.diffStr !== undefined && item.diffStr.trim().length > 0) return true;
  if (
    (item.oldStr !== undefined || item.newStr !== undefined) &&
    item.oldStr !== item.newStr &&
    ((item.oldStr?.length ?? 0) > 0 || (item.newStr?.length ?? 0) > 0)
  ) {
    return true;
  }
  if (
    item.changes !== undefined &&
    item.changes.length > 0 &&
    item.changes.some(
      (change) => change.path.trim().length > 0 && change.operation.trim().length > 0,
    )
  ) {
    return true;
  }
  return false;
}

/** Reduces a stored turn item to non-content metadata for the bounded in-memory marker. */
export function extractShadowItemMetadata(item: OrchestrationV2TurnItem): ShadowItemMetadata {
  return {
    status: item.status,
    hasParentItem: item.parentItemId !== null,
    nonExecuted: item.toolNonExecutionKind !== undefined,
    ...(failureMayBeRefusal(item) ? { mayBeRefusal: true as const } : {}),
    ...(item.type === "command_execution"
      ? {
          commandFailed:
            item.outputIndicatesFailure === true ||
            (item.exitCode !== undefined && item.exitCode !== 0),
        }
      : {}),
    ...(item.type === "dynamic_tool"
      ? {
          knownStructuredTool:
            item.receiptUndone === true ||
            KNOWN_STRUCTURED_OUTCOME_TOOLS.has(bareToolName(item.toolName)),
          ...(changedStoreApp(item) ? { changedApp: true as const } : {}),
        }
      : {}),
    ...(item.type === "user_message" ? { userInputIntent: item.inputIntent } : {}),
  };
}

export function isPrecisionShadowBuildEnabled(
  serverMode: ServerConfig.RuntimeMode,
  buildOrigin: ServerConfig.BuildOrigin,
): boolean {
  return serverMode === "desktop" && buildOrigin === "team-dmg";
}

function isEligibleHumanThread(thread: Pick<OrchestrationV2AppThread, "lineage">): boolean {
  return thread.lineage.relationshipToParent !== "subagent" && thread.lineage.sideChat !== true;
}

type HumanMessageCandidate = Pick<
  OrchestrationV2ConversationMessage,
  "createdBy" | "creationSource" | "text"
> &
  Partial<
    Pick<
      OrchestrationV2ConversationMessage,
      | "role"
      | "scheduledTaskId"
      | "senderThreadId"
      | "linkedSender"
      | "idleCompaction"
      | "workflowScript"
      | "notification"
      | "delegatedCompletion"
    >
  >;

function isEligibleHumanMessage(message: HumanMessageCandidate): boolean {
  if (
    (message.role ?? "user") !== "user" ||
    message.createdBy !== "user" ||
    (message.creationSource !== "web" && message.creationSource !== "mobile") ||
    message.scheduledTaskId !== undefined ||
    message.senderThreadId !== undefined ||
    message.linkedSender !== undefined ||
    message.idleCompaction !== undefined ||
    message.workflowScript === true ||
    message.notification !== undefined ||
    message.delegatedCompletion !== undefined ||
    isSlashCommandMessage({ role: message.role ?? "user", text: message.text })
  ) {
    return false;
  }
  return message.text.trim().length > 0 && message.text.length <= 4096;
}

function isEligiblePlainRun(
  run: Pick<
    OrchestrationV2Run,
    | "restartContinuationOfRunId"
    | "manualContinuationOfRunId"
    | "usageLimitContinuationOfRunId"
    | "delegatedTaskId"
    | "delegatedCompletion"
    | "outputSchema"
    | "sourcePlanRef"
  >,
): boolean {
  return (
    run.restartContinuationOfRunId === undefined &&
    run.manualContinuationOfRunId === undefined &&
    run.usageLimitContinuationOfRunId === undefined &&
    run.delegatedTaskId === undefined &&
    run.delegatedCompletion === undefined &&
    run.outputSchema === undefined &&
    run.sourcePlanRef === undefined
  );
}

/**
 * Checks whether a starting turn is a clean human follow-up immediately after a
 * completed prior run on the same thread and provider thread. Uses only records
 * already loaded by `getTurnStartContext` (zero extra queries).
 */
export function findEligibleImmediatePriorRun(input: {
  readonly thread: Pick<OrchestrationV2AppThread, "id" | "lineage">;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly currentRun: OrchestrationV2Run;
  readonly currentAttempt: Pick<OrchestrationV2RunAttempt, "reason">;
  readonly currentRunTurnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly currentMessage: OrchestrationV2ConversationMessage;
}): { readonly priorRunId: RunId; readonly priorUserMessageId: MessageId } | undefined {
  const { thread, runs, currentRun, currentAttempt, currentRunTurnItems, currentMessage } = input;
  if (
    currentAttempt.reason !== "initial" ||
    !isEligibleHumanThread(thread) ||
    !isEligiblePlainRun(currentRun) ||
    currentRun.threadId !== thread.id ||
    currentRun.ordinal < 2 ||
    currentRun.providerThreadId === null ||
    currentRun.freshContext === true ||
    currentRun.explicitQueue === true ||
    currentRun.queuePosition != null ||
    currentRun.steerWhenReadyRunId !== undefined ||
    !isEligibleHumanMessage(currentMessage) ||
    currentMessage.threadId !== thread.id ||
    currentMessage.runId !== currentRun.id ||
    currentMessage.id !== currentRun.userMessageId
  ) {
    return undefined;
  }

  // Require an unambiguous `turn_start` user_message item (excludes queued and steered turns).
  const currentUserItems = currentRunTurnItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> =>
      item.type === "user_message",
  );
  if (currentUserItems.length !== 1) return undefined;
  const [currentUserItem] = currentUserItems;
  if (
    currentUserItem === undefined ||
    currentUserItem.threadId !== thread.id ||
    currentUserItem.runId !== currentRun.id ||
    currentUserItem.messageId !== currentMessage.id ||
    currentUserItem.inputIntent !== "turn_start"
  ) {
    return undefined;
  }

  // Skip when any earlier run on this thread is still active or queued.
  if (
    runs.some(
      (candidate) =>
        candidate.ordinal < currentRun.ordinal &&
        (candidate.status === "starting" ||
          candidate.status === "running" ||
          candidate.status === "queued"),
    )
  ) {
    return undefined;
  }

  const priorRun = runs.find((candidate) => candidate.ordinal === currentRun.ordinal - 1);
  if (
    priorRun === undefined ||
    priorRun.threadId !== thread.id ||
    priorRun.status !== "completed" ||
    priorRun.completedAt === null ||
    priorRun.providerThreadId === null ||
    priorRun.providerThreadId !== currentRun.providerThreadId ||
    !isEligiblePlainRun(priorRun)
  ) {
    return undefined;
  }

  // Require the human follow-up to be requested strictly after the prior run completed.
  if (
    DateTime.toEpochMillis(currentRun.requestedAt) <= DateTime.toEpochMillis(priorRun.completedAt)
  ) {
    return undefined;
  }

  return { priorRunId: priorRun.id, priorUserMessageId: priorRun.userMessageId };
}

type ToolItemState = "pending" | "completed" | "failed";

interface OpenShadowRun {
  readonly threadId: ThreadId;
  readonly lifecycleObserved: boolean;
  readonly humanOrigin: boolean;
  readonly fileChanges: Map<string, ToolItemState>;
  readonly nonEditTools: Map<string, ToolItemState>;
  readonly rootTurnIds: Set<string>;
  changedApp: boolean;
  disqualified: boolean;
}

interface EligibleShadowRun {
  readonly threadId: ThreadId;
  readonly slice: PrecisionShadowSlice;
  readonly hadFailedStep: boolean;
}

export interface EligiblePriorRun {
  readonly slice: PrecisionShadowSlice;
  readonly hadFailedStep: boolean;
}

function evictOldest<K>(collection: Map<K, unknown> | Set<K>, cap: number): void {
  if (collection.size <= cap) return;
  const oldest = collection.keys().next().value;
  if (oldest !== undefined) collection.delete(oldest);
}

/**
 * Lightweight bounded in-memory run marker. Retains zero message text, diffs, or
 * filenames: only run IDs, thread IDs, and bounded edit-eligibility states.
 */
export class PrecisionShadowTracker {
  private readonly open = new Map<RunId, OpenShadowRun>();
  private readonly settled = new Set<RunId>();
  private readonly itemsBeforeStart = new Set<RunId>();
  private readonly eligible = new Map<RunId, EligibleShadowRun>();
  private readonly evaluated = new Set<RunId>();

  start(input: {
    readonly runId: RunId;
    readonly threadId: ThreadId | undefined;
    readonly humanOrigin: boolean;
    readonly restartContinuation: boolean;
  }): void {
    const { runId, threadId } = input;
    if (threadId === undefined || this.settled.has(runId) || this.open.has(runId)) return;
    const lifecycleObserved = !input.restartContinuation && !this.itemsBeforeStart.delete(runId);
    this.open.set(runId, {
      threadId,
      lifecycleObserved,
      humanOrigin: input.humanOrigin,
      fileChanges: new Map(),
      nonEditTools: new Map(),
      rootTurnIds: new Set(),
      changedApp: false,
      disqualified: !lifecycleObserved || !input.humanOrigin,
    });
    evictOldest(this.open, MAX_OPEN_RUNS);
  }

  observeItem(observation: {
    readonly threadId: ThreadId;
    readonly deliveredRunId: RunId | undefined;
    readonly item: {
      readonly id: string;
      readonly type: string;
      readonly runId: RunId | null;
      readonly threadId: ThreadId;
    };
    readonly shadow?: ShadowItemMetadata;
  }): void {
    const { item, shadow } = observation;
    if (item.threadId !== observation.threadId) return;

    // Never infer task ownership from an unbound item.
    if (item.runId === null) {
      if (observation.deliveredRunId !== undefined) {
        const delivered = this.open.get(observation.deliveredRunId);
        if (delivered !== undefined) delivered.disqualified = true;
      }
      return;
    }

    if (this.settled.has(item.runId)) return;
    const entry = this.open.get(item.runId);
    if (entry === undefined) {
      this.itemsBeforeStart.add(item.runId);
      evictOldest(this.itemsBeforeStart, MAX_OPEN_RUNS);
      return;
    }

    if (
      entry.threadId !== item.threadId ||
      (observation.deliveredRunId !== undefined && observation.deliveredRunId !== item.runId)
    ) {
      entry.disqualified = true;
      return;
    }

    // Without structured status metadata or for nested child items, stay conservative and skip.
    if (shadow === undefined || shadow.hasParentItem) {
      entry.disqualified = true;
      return;
    }

    if (entry.disqualified) return;

    if (DISQUALIFYING_ITEM_TYPES.has(item.type)) {
      entry.disqualified = true;
      return;
    }

    if (item.type === "user_message") {
      if (shadow.userInputIntent !== undefined && shadow.userInputIntent !== "turn_start") {
        entry.disqualified = true;
      }
      return;
    }

    if (item.type === "file_change") {
      if (!entry.fileChanges.has(item.id) && entry.fileChanges.size >= MAX_TRACKED_ITEMS_PER_RUN) {
        entry.disqualified = true;
        return;
      }
      if (
        shadow.status === "cancelled" ||
        shadow.status === "interrupted" ||
        shadow.nonExecuted ||
        shadow.mayBeRefusal === true
      ) {
        entry.disqualified = true;
        return;
      }
      // A failed edit does not rule the run out; the stored records decide if the reply came after.
      if (shadow.status === "failed") {
        entry.fileChanges.set(item.id, "failed");
        return;
      }
      if (shadow.status === "completed") {
        // Check the diff only during the consent-gated, run-scoped read.
        entry.fileChanges.set(item.id, "completed");
        return;
      }
      entry.fileChanges.set(item.id, "pending");
      return;
    }

    if (NON_EDIT_TOOL_TYPES.has(item.type)) {
      if (
        !entry.nonEditTools.has(item.id) &&
        entry.nonEditTools.size >= MAX_TRACKED_ITEMS_PER_RUN
      ) {
        entry.disqualified = true;
        return;
      }
      if (
        shadow.status === "cancelled" ||
        shadow.status === "interrupted" ||
        shadow.nonExecuted ||
        shadow.mayBeRefusal === true ||
        shadow.knownStructuredTool === true ||
        // An approval that did not go through may be a refusal.
        (item.type === "approval_request" && shadow.status === "failed")
      ) {
        entry.disqualified = true;
        return;
      }
      if (shadow.status === "failed" || shadow.commandFailed === true) {
        entry.nonEditTools.set(item.id, "failed");
        return;
      }
      if (shadow.changedApp === true) entry.changedApp = true;
      if (shadow.status === "completed") {
        entry.nonEditTools.set(item.id, "completed");
        return;
      }
      entry.nonEditTools.set(item.id, "pending");
      return;
    }

    if (PASSIVE_ITEM_TYPES.has(item.type)) {
      if (
        shadow.status === "failed" ||
        shadow.status === "cancelled" ||
        shadow.status === "interrupted"
      ) {
        entry.disqualified = true;
      }
      return;
    }

    // Any unknown item type keeps the run ambiguous and excluded.
    entry.disqualified = true;
  }

  observeTurn(input: {
    readonly runId: RunId | undefined;
    readonly segment: string | undefined;
    readonly providerTurn: OrchestrationV2ProviderTurn;
  }): void {
    const { runId, segment, providerTurn } = input;
    if (runId === undefined || this.settled.has(runId)) return;
    const entry = this.open.get(runId);
    if (entry === undefined) return;
    if (
      segment !== "initial" ||
      providerTurn.status !== "completed" ||
      providerTurn.turnTokenUsage?.hasSubagents === true ||
      providerTurn.turnTokenUsage?.localCommand === true
    ) {
      entry.disqualified = true;
      return;
    }
    if (entry.disqualified) return;
    entry.rootTurnIds.add(String(providerTurn.id));
    if (entry.rootTurnIds.size > 1) {
      entry.disqualified = true;
    }
  }

  settle(report: {
    readonly runId: RunId;
    readonly status: OrchestrationV2ProviderTurn["status"];
    readonly childrenRunning: boolean;
  }): void {
    if (this.settled.has(report.runId)) return;
    this.settled.add(report.runId);
    evictOldest(this.settled, MAX_OPEN_RUNS);

    const entry = this.open.get(report.runId);
    this.open.delete(report.runId);
    this.itemsBeforeStart.delete(report.runId);

    if (
      entry === undefined ||
      entry.disqualified ||
      !entry.lifecycleObserved ||
      !entry.humanOrigin ||
      report.status !== "completed" ||
      report.childrenRunning ||
      entry.rootTurnIds.size !== 1
    ) {
      return;
    }

    let completedEdits = 0;
    let hadFailedStep = false;
    for (const state of [...entry.fileChanges.values(), ...entry.nonEditTools.values()]) {
      if (state === "pending") return;
      if (state === "failed") hadFailedStep = true;
    }
    for (const state of entry.fileChanges.values()) {
      if (state === "completed") completedEdits += 1;
    }
    // Any edit attempt makes it a file edit run, which needs at least one edit that went through.
    if (entry.fileChanges.size === 0 ? !entry.changedApp : completedEdits === 0) return;

    this.eligible.set(report.runId, {
      threadId: entry.threadId,
      slice: entry.fileChanges.size === 0 ? "app_action" : "file_change",
      hadFailedStep,
    });
    evictOldest(this.eligible, MAX_ELIGIBLE_RUNS);
  }

  hasCandidates(): boolean {
    return this.eligible.size > 0;
  }

  /** Atomically consumes an eligible prior-run marker so each run is scored at most once. */
  takeEligiblePriorRun(priorRunId: RunId, threadId: ThreadId): EligiblePriorRun | undefined {
    if (this.evaluated.has(priorRunId)) {
      this.eligible.delete(priorRunId);
      return undefined;
    }
    const marker = this.eligible.get(priorRunId);
    if (marker === undefined || marker.threadId !== threadId) return undefined;
    this.eligible.delete(priorRunId);
    this.evaluated.add(priorRunId);
    evictOldest(this.evaluated, MAX_EVALUATED_RUNS);
    return { slice: marker.slice, hadFailedStep: marker.hadFailedStep };
  }

  /** Test-only inspection helper. */
  hasEligibleRun(runId: RunId): boolean {
    return this.eligible.has(runId);
  }
}

/**
 * Extracts `(request, assistant, next)` from exact run-scoped stored records.
 * Re-verifies bound IDs, human authorship, the slice's completed file edits or app changes,
 * and a completed non-async assistant reply after the last one and after the last failed attempt.
 * A failed attempt counts only as an ordinary failure, never one that may be a refusal.
 */
export function extractPriorRunTriple(input: {
  readonly slice: PrecisionShadowSlice;
  readonly threadId: ThreadId;
  readonly priorRunId: RunId;
  readonly priorUserMessageId: MessageId;
  readonly records: PriorRunRecordsSnapshot;
  readonly nextMessageText: string;
}): PrecisionReviewTriple | null {
  const { slice, threadId, priorRunId, priorUserMessageId, records, nextMessageText } = input;

  const priorUserMessage = records.messages.find(
    (message) =>
      message.id === priorUserMessageId &&
      message.threadId === threadId &&
      message.runId === priorRunId,
  );
  if (priorUserMessage === undefined || !isEligibleHumanMessage(priorUserMessage)) {
    return null;
  }

  const userItems = records.turnItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> =>
      item.type === "user_message",
  );
  if (userItems.length !== 1) return null;
  const [priorUserItem] = userItems;
  if (
    priorUserItem === undefined ||
    priorUserItem.threadId !== threadId ||
    priorUserItem.runId !== priorRunId ||
    priorUserItem.parentItemId !== null ||
    priorUserItem.messageId !== priorUserMessageId ||
    priorUserItem.inputIntent !== "turn_start"
  ) {
    return null;
  }

  const fileChanges = records.turnItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }> =>
      item.type === "file_change",
  );
  const appChanges =
    slice === "app_action"
      ? records.turnItems.filter(
          (item): item is DynamicToolItem => item.type === "dynamic_tool" && changedStoreApp(item),
        )
      : [];
  if ((slice === "app_action") !== (fileChanges.length === 0)) return null;
  const isOrdinaryFailure = (item: OrchestrationV2TurnItem) =>
    item.status === "failed" &&
    item.toolNonExecutionKind === undefined &&
    !failureMayBeRefusal(item);
  // A refused, stopped or unfinished tool call rules the run out, as it does while it runs.
  for (const item of records.turnItems) {
    if (item.type === "dynamic_tool" && item.status !== "completed" && !isOrdinaryFailure(item)) {
      return null;
    }
  }
  const failedEdits = fileChanges.filter(isOrdinaryFailure);
  const work =
    slice === "app_action" ? appChanges : fileChanges.filter((item) => !failedEdits.includes(item));
  if (work.length === 0) return null;
  let lastWorkOrdinal = -1;
  for (const item of work) {
    if (
      item.threadId !== threadId ||
      item.runId !== priorRunId ||
      item.parentItemId !== null ||
      (item.type === "file_change" ? !hasActualFileChange(item) : item.receiptUndone === true)
    ) {
      return null;
    }
    lastWorkOrdinal = Math.max(lastWorkOrdinal, item.ordinal);
  }
  // The reply must also come after the last failed edit, or after the last failed app call.
  const failedAttempts =
    slice === "app_action"
      ? records.turnItems.filter(
          (item) =>
            item.type === "dynamic_tool" &&
            item.status === "failed" &&
            APP_TOOLS.has(bareToolName(item.toolName)),
        )
      : failedEdits;
  for (const item of failedAttempts) {
    if (item.threadId !== threadId || item.runId !== priorRunId || item.parentItemId !== null) {
      return null;
    }
    lastWorkOrdinal = Math.max(lastWorkOrdinal, item.ordinal);
  }

  const assistantItems = records.turnItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "assistant_message" }> =>
      item.type === "assistant_message",
  );
  if (assistantItems.length === 0) return null;
  if (assistantItems.some((item) => item.status !== "completed" || item.streaming)) {
    return null;
  }

  const finalAssistants = assistantItems
    .filter(
      (item) =>
        item.threadId === threadId &&
        item.runId === priorRunId &&
        item.parentItemId === null &&
        item.delivery !== "async" &&
        item.phase !== "commentary" &&
        item.phase !== "partial_answer",
    )
    .toSorted((left, right) => left.ordinal - right.ordinal);
  const lastAssistant = finalAssistants.at(-1);
  if (lastAssistant === undefined || lastAssistant.ordinal <= lastWorkOrdinal) {
    return null;
  }

  const assistantText =
    lastAssistant.textOmitted === true
      ? records.messages.find(
          (message) =>
            message.id === lastAssistant.messageId &&
            message.threadId === threadId &&
            message.runId === priorRunId &&
            message.role === "assistant" &&
            !message.streaming,
        )?.text
      : lastAssistant.text;

  if (assistantText === undefined) return null;

  const triple: PrecisionReviewTriple = [priorUserMessage.text, assistantText, nextMessageText];
  return isValidPrecisionReviewTriple(triple) ? triple : null;
}

/**
 * Runs one guarded offline precision-shadow evaluation and emits at most one
 * anonymous closed-enum event. Checks deployment and consent before any read or
 * scoring, and re-checks consent before emission.
 */
export const evaluateAndRecordPrecisionShadow = Effect.fn(
  "PrecisionShadowReview.evaluateAndRecord",
)(function* (input: {
  readonly serverMode: ServerConfig.RuntimeMode;
  readonly buildOrigin: ServerConfig.BuildOrigin;
  readonly analytics: AnalyticsService.AnalyticsService["Service"];
  readonly model: PrecisionModel;
  readonly slice: PrecisionShadowSlice;
  readonly hadFailedStep: boolean;
  readonly candidate: NextHumanTurnShadowInput;
}): Effect.fn.Return<PrecisionReviewOutcome | null> {
  if (!isPrecisionShadowBuildEnabled(input.serverMode, input.buildOrigin)) {
    return null;
  }

  // Gate on existing usage consent before reading any conversation text or scoring.
  if (!(yield* input.analytics.isEnabled)) {
    return null;
  }

  const records = yield* input.candidate
    .loadPriorRun(input.slice)
    .pipe(Effect.catchCause(() => Effect.succeed(null)));
  if (records === null || !(yield* input.analytics.isEnabled)) return null;

  const triple = extractPriorRunTriple({
    slice: input.slice,
    threadId: input.candidate.threadId,
    priorRunId: input.candidate.priorRunId,
    priorUserMessageId: input.candidate.priorUserMessageId,
    records,
    nextMessageText: input.candidate.nextMessageText,
  });
  if (triple === null) return null;

  const language = detectEnglishLanguage(triple);
  if (language !== "en") return null;

  const scored = yield* input.model.score(triple);
  // The linear classifier answers whenever the bundled model cannot.
  const suggestion =
    scored === null
      ? suggestPrecisionReview(() => triple, {
          consent: true,
          actor: "human",
          terminal: true,
          attempted: true,
          result: "unknown",
          language,
        })
      : scored.fired
        ? (guardPrecisionSuggestion(triple, "value_mismatch") ?? "persistent_issue")
        : null;
  const outcome: PrecisionReviewOutcome = suggestion ?? "abstain";

  // Re-check usage consent immediately before emitting the anonymous shadow event.
  if (!(yield* input.analytics.isEnabled)) {
    return null;
  }

  const properties: PrecisionShadowEventProperties = {
    outcome,
    slice: input.slice,
    modelVersion: scored?.version ?? PRECISION_REVIEW_MODEL_VERSION,
    hadFailedStep: input.hadFailedStep,
  };
  const queued = yield* input.analytics.record(PRECISION_SHADOW_EVENT, properties, {
    anonymous: true,
  });
  return queued ? outcome : null;
});
