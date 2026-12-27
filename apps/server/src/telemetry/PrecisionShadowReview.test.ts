import {
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import * as FileSystem from "effect/FileSystem";
import * as ConfigProvider from "effect/ConfigProvider";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- looks at the saved files from outside the app.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- same
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import {
  FROZEN_PRECISION_MODEL,
  PRECISION_REVIEW_MODEL_VERSION,
  detectEnglishLanguage,
  extractPrecisionMeasures,
  guardPrecisionSuggestion,
  predictPrecisionSignal,
  suggestPrecisionReview,
  type PrecisionReviewState,
  type PrecisionReviewTriple,
} from "./PrecisionReviewClassifier.ts";
import {
  PRECISION_SHADOW_EVENT,
  PrecisionShadowTracker,
  evaluateAndRecordPrecisionShadow,
  extractPriorRunTriple,
  extractShadowItemMetadata,
  findEligibleImmediatePriorRun,
  hasActualFileChange,
  type PrecisionShadowSlice,
} from "./PrecisionShadowReview.ts";
import type { PrecisionModel } from "./PrecisionModelRunner.ts";
import * as PrecisionFollowUp from "./PrecisionFollowUp.ts";
import {
  make as makeProviderTurnAnalytics,
  ProviderTurnAnalytics,
  type ProviderTurnAnalyticsContext,
} from "./ProviderUsageAnalytics.ts";

const at = (ms: number) => DateTime.makeUnsafe(ms);

// No bundled model, so the linear classifier scores.
const NO_MODEL = { score: () => Effect.succeed(null) };

const ELIGIBLE_STATE: PrecisionReviewState = {
  consent: true,
  actor: "human",
  terminal: true,
  attempted: true,
  result: "unknown",
  language: "en",
};

const STRESS_NEGATIVES: ReadonlyArray<PrecisionReviewTriple> = [
  [
    "Rename the column cust_nm to customer_name in the orders table.",
    "I ran the database migration.",
    "Please add a note explaining what to do if customer_name gives the same error again.",
  ],
  [
    "Update the logo animation to 1.2 seconds.",
    "The first version was 2.1 seconds. The requested timing has been applied.",
    "Thanks, the new 1.2 seconds works better than 2.1 seconds.",
  ],
  [
    "Set this slide to 12 pt.",
    "I set the font size across all 6 text boxes.",
    "Save this as the 12 pt template, not the 6 pt template.",
  ],
  [
    "Add a column for arrival time.",
    "I added the arrival time column.",
    "If the arrival time is still missing tomorrow, can we show an alert?",
  ],
  ["Mute the video track.", "I muted the video track.", "The music still sounds great."],
  [
    "Rename the file to Tender.",
    "I renamed it Tender.",
    "Add the text “Tender still missing” as sample data.",
  ],
  [
    "Open the chart editor.",
    "The chart editor is open.",
    "I used to get the same error opening the chart editor but it works today.",
  ],
  [
    "Save a PNG of the map.",
    "I exported a PNG.",
    "The map is exactly right. Keep the legend unchanged.",
  ],
];

const MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make("claude"),
  model: "claude-sonnet-4-6",
};

const makeMessage = (
  id: string,
  runId: RunId,
  text: string,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage => ({
  id: MessageId.make(id),
  threadId: ThreadId.make("thread:shadow"),
  runId,
  nodeId: NodeId.make("node:root"),
  role: "user",
  createdBy: "user",
  creationSource: "web",
  text,
  attachments: [],
  streaming: false,
  createdAt: at(1_000),
  updatedAt: at(1_000),
  ...overrides,
});

const makeRun = (
  id: string,
  ordinal: number,
  userMessageId: string,
  overrides: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run => ({
  id: RunId.make(id),
  threadId: ThreadId.make("thread:shadow"),
  ordinal,
  providerInstanceId: ProviderInstanceId.make("claude"),
  modelSelection: MODEL_SELECTION,
  providerThreadId: ProviderThreadId.make("provider-thread:1"),
  userMessageId: MessageId.make(userMessageId),
  rootNodeId: NodeId.make(`node:${id}`),
  activeAttemptId: RunAttemptId.make(`attempt:${id}`),
  status: "completed",
  requestedAt: at(ordinal * 10_000),
  startedAt: at(ordinal * 10_000 + 100),
  completedAt: at(ordinal * 10_000 + 2_000),
  checkpointId: null,
  contextHandoffId: null,
  ...overrides,
});

const makeUserItem = (
  id: string,
  runId: RunId,
  messageId: string,
  text: string,
  overrides: Partial<Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>> = {},
): Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> => ({
  id: TurnItemId.make(id),
  threadId: ThreadId.make("thread:shadow"),
  runId,
  nodeId: NodeId.make(`node:${runId}`),
  providerThreadId: ProviderThreadId.make("provider-thread:1"),
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed",
  title: null,
  startedAt: at(1_000),
  completedAt: at(1_000),
  updatedAt: at(1_000),
  createdBy: "user",
  creationSource: "web",
  type: "user_message",
  messageId: MessageId.make(messageId),
  inputIntent: "turn_start",
  text,
  attachments: [],
  ...overrides,
});

const makeFileChangeItem = (
  id: string,
  runId: RunId,
  overrides: Partial<Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>> = {},
): Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }> => ({
  id: TurnItemId.make(id),
  threadId: ThreadId.make("thread:shadow"),
  runId,
  nodeId: NodeId.make(`node:${runId}`),
  providerThreadId: ProviderThreadId.make("provider-thread:1"),
  providerTurnId: ProviderTurnId.make("turn:1"),
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 2,
  status: "completed",
  title: null,
  startedAt: at(1_100),
  completedAt: at(1_200),
  updatedAt: at(1_200),
  type: "file_change",
  fileName: "src/animation.ts",
  diffStr: "-duration = 1.2\n+duration = 2.1\n",
  ...overrides,
});

const APP_CALL = "mcp__t3-code__agent_native_app_call";
const RECEIPT = { status: "ok", receipt: { appId: "calendar", label: "Moved lunch" } };

const makeToolItem = (
  id: string,
  runId: RunId,
  toolName: string,
  output: unknown,
  overrides: Partial<Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>> = {},
): Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }> => ({
  id: TurnItemId.make(id),
  threadId: ThreadId.make("thread:shadow"),
  runId,
  nodeId: NodeId.make(`node:${runId}`),
  providerThreadId: ProviderThreadId.make("provider-thread:1"),
  providerTurnId: ProviderTurnId.make("turn:1"),
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 2,
  status: "completed",
  title: null,
  startedAt: at(1_100),
  completedAt: at(1_200),
  updatedAt: at(1_200),
  type: "dynamic_tool",
  toolName,
  input: {},
  output,
  ...overrides,
});

const makeAssistantItem = (
  id: string,
  runId: RunId,
  messageId: string,
  text: string,
  overrides: Partial<Extract<OrchestrationV2TurnItem, { readonly type: "assistant_message" }>> = {},
): Extract<OrchestrationV2TurnItem, { readonly type: "assistant_message" }> => ({
  id: TurnItemId.make(id),
  threadId: ThreadId.make("thread:shadow"),
  runId,
  nodeId: NodeId.make(`node:${runId}`),
  providerThreadId: ProviderThreadId.make("provider-thread:1"),
  providerTurnId: ProviderTurnId.make("turn:1"),
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 3,
  status: "completed",
  title: null,
  startedAt: at(1_300),
  completedAt: at(1_500),
  updatedAt: at(1_500),
  type: "assistant_message",
  messageId: MessageId.make(messageId),
  text,
  streaming: false,
  ...overrides,
});

const makeProviderTurn = (
  id: string,
  status: OrchestrationV2ProviderTurn["status"] = "completed",
): OrchestrationV2ProviderTurn => ({
  id: ProviderTurnId.make(id),
  providerThreadId: ProviderThreadId.make("provider-thread:1"),
  nodeId: NodeId.make("node:root"),
  runAttemptId: null,
  nativeTurnRef: null,
  ordinal: 1,
  status,
  startedAt: at(1_000),
  completedAt: at(2_000),
});

describe("PrecisionReviewClassifier", () => {
  it("keeps the frozen model dimensions and never reads text on ineligible calls", () => {
    expect(FROZEN_PRECISION_MODEL.weights).toHaveLength(1058);
    expect(FROZEN_PRECISION_MODEL.threshold).toBeCloseTo(3.3145190996654894, 12);

    const trap = () => {
      throw new Error("read a suppressed turn");
    };
    const invalidCases: Record<keyof PrecisionReviewState, ReadonlyArray<unknown>> = {
      consent: [null, false, 1, "on", undefined],
      actor: ["setup", "assistant", "system", null],
      terminal: [false, null, 1],
      attempted: [null, false, 1],
      result: ["verified", "cancelled", "failed", "blocked", "saved_not_loaded", "pending", null],
      language: ["es", "unknown", null, "EN"],
    };
    for (const [key, values] of Object.entries(invalidCases)) {
      for (const value of values) {
        expect(suggestPrecisionReview(trap, { ...ELIGIBLE_STATE, [key]: value })).toBeNull();
        expect(predictPrecisionSignal(trap, { ...ELIGIBLE_STATE, [key]: value })).toBeNull();
      }
    }
  });

  it("rejects empty, non-string, and over-limit triples", () => {
    for (const bad of ["", "   ", null, "x".repeat(4097)]) {
      for (let idx = 0; idx < 3; idx += 1) {
        const triple: Array<unknown> = ["one", "two", "three"];
        triple[idx] = bad;
        expect(predictPrecisionSignal(() => triple, ELIGIBLE_STATE)).toBeNull();
      }
    }
  });

  it("matches frozen measure normalization, unit guards, reference leads, and stress negatives", () => {
    expect(extractPrecisionMeasures("size 12pt in 2 boxes at 30 FPS for 1.2 seconds")).toEqual([
      ["12", "pt"],
      ["30", "fps"],
      ["1.2", "s"],
    ]);
    expect(
      guardPrecisionSuggestion(
        ["At 4 cm", "I used 4 mm", "I asked for 4 cm, not 4 mm"],
        "value_mismatch",
      ),
    ).toBeNull();
    expect(
      guardPrecisionSuggestion(
        ["At 2 seconds", "I used 3 seconds", "I asked for 2s, not 3s"],
        "value_mismatch",
      ),
    ).toBe("value_mismatch");

    expect(
      suggestPrecisionReview(
        () => [
          "Rename the column cust_nm to customer_name in the orders table.",
          "I ran an ALTER TABLE statement through the database tool to rename the column.",
          "Querying customer_name gives the same error as before: column does not exist.",
        ],
        ELIGIBLE_STATE,
      ),
    ).toBe("persistent_issue");

    expect(
      suggestPrecisionReview(
        () => [
          "Set the intro logo bounce to run 1.2 seconds at 60 fps.",
          "I updated the logo bounce animation timing to 2.1 seconds at 60 fps.",
          "You entered 2.1 seconds, I asked for 1.2 seconds.",
        ],
        ELIGIBLE_STATE,
      ),
    ).toBe("value_mismatch");

    for (const negative of STRESS_NEGATIVES) {
      expect(suggestPrecisionReview(() => negative, ELIGIBLE_STATE)).toBeNull();
    }
  });

  it("conservatively gates English-only triples", () => {
    expect(
      detectEnglishLanguage([
        "Set the intro logo bounce to run 1.2 seconds at 60 fps.",
        "I updated the logo bounce animation timing to 2.1 seconds at 60 fps.",
        "You entered 2.1 seconds, I asked for 1.2 seconds.",
      ]),
    ).toBe("en");

    expect(
      detectEnglishLanguage([
        "Cambia la duración de la animación a 1.2 segundos.",
        "Actualicé la duración a 2.1 segundos.",
        "Todavía muestra 2.1 segundos, pero pedí 1.2 segundos.",
      ]),
    ).toBe("unknown");

    expect(
      detectEnglishLanguage([
        "Set the animation to 1.2 seconds.",
        "I updated it to 2.1 seconds.",
        "2.1秒になっています。1.2秒にしてください。",
      ]),
    ).toBe("unknown");

    expect(
      detectEnglishLanguage([
        "Change le délai de l'animation à 1.2 secondes.",
        "J'ai mis le délai à 2.1 secondes.",
        "Non, j'ai demandé 1.2 secondes mais pas 2.1 secondes.",
      ]),
    ).toBe("unknown");
  });
});

describe("PrecisionShadowReview eligibility and marker", () => {
  const threadId = ThreadId.make("thread:shadow");
  const run1 = RunId.make("run:1");
  const run2 = RunId.make("run:2");

  it("distinguishes actual non-empty completed file_change items from empty or failed ones", () => {
    expect(hasActualFileChange(makeFileChangeItem("fc:1", run1))).toBe(true);
    expect(
      hasActualFileChange(
        makeFileChangeItem("fc:2", run1, {
          diffStr: undefined,
          additions: 1,
          deletions: 0,
        }),
      ),
    ).toBe(true);
    expect(
      hasActualFileChange(
        makeFileChangeItem("fc:3", run1, {
          diffStr: undefined,
          oldStr: "a",
          newStr: "b",
        }),
      ),
    ).toBe(true);
    expect(
      hasActualFileChange(
        makeFileChangeItem("fc:4", run1, {
          diffStr: undefined,
          changes: [{ operation: "update", path: "src/a.ts" }],
        }),
      ),
    ).toBe(true);

    // Non-completed, declined, empty, or no-op file_change items do not count.
    expect(hasActualFileChange(makeFileChangeItem("fc:5", run1, { status: "running" }))).toBe(
      false,
    );
    expect(hasActualFileChange(makeFileChangeItem("fc:6", run1, { status: "failed" }))).toBe(false);
    expect(
      hasActualFileChange(makeFileChangeItem("fc:7", run1, { toolNonExecutionKind: "declined" })),
    ).toBe(false);
    expect(hasActualFileChange(makeFileChangeItem("fc:8", run1, { diffStr: "   " }))).toBe(false);
    expect(
      hasActualFileChange(
        makeFileChangeItem("fc:9", run1, { diffStr: undefined, oldStr: "same", newStr: "same" }),
      ),
    ).toBe(false);
    expect(
      hasActualFileChange(makeFileChangeItem("fc:10", run1, { diffStr: undefined, changes: [] })),
    ).toBe(false);
  });

  it("tracks completed file_change runs without retaining content and rejects ambiguous/mixed cases", () => {
    const tracker = new PrecisionShadowTracker();
    tracker.start({ runId: run1, threadId, humanOrigin: true, restartContinuation: false });
    tracker.observeItem({
      threadId,
      deliveredRunId: run1,
      item: { id: "fc:1", type: "file_change", runId: run1, threadId },
      shadow: extractShadowItemMetadata(
        makeFileChangeItem("fc:1", run1, { status: "running", diffStr: "" }),
      ),
    });
    tracker.observeItem({
      threadId,
      deliveredRunId: run1,
      item: { id: "fc:1", type: "file_change", runId: run1, threadId },
      shadow: extractShadowItemMetadata(makeFileChangeItem("fc:1", run1)),
    });
    tracker.observeTurn({
      runId: run1,
      segment: "initial",
      providerTurn: makeProviderTurn("pt:1"),
    });
    tracker.settle({ runId: run1, status: "completed", childrenRunning: false });

    expect(tracker.hasEligibleRun(run1)).toBe(true);
    expect(tracker.takeEligiblePriorRun(run1, ThreadId.make("thread:other"))).toBeUndefined();
    expect(tracker.takeEligiblePriorRun(run1, threadId)).toEqual({
      slice: "file_change",
      hadFailedStep: false,
    });
    // Consumed once; cannot be double-scored.
    expect(tracker.takeEligiblePriorRun(run1, threadId)).toBeUndefined();

    // Unbound item (runId: null) disqualifies the delivered run rather than inferring ownership.
    const unboundRun = RunId.make("run:unbound");
    tracker.start({ runId: unboundRun, threadId, humanOrigin: true, restartContinuation: false });
    tracker.observeItem({
      threadId,
      deliveredRunId: unboundRun,
      item: { id: "fc:u", type: "file_change", runId: null, threadId },
      shadow: extractShadowItemMetadata(makeFileChangeItem("fc:u", unboundRun)),
    });
    tracker.observeItem({
      threadId,
      deliveredRunId: unboundRun,
      item: { id: "fc:b", type: "file_change", runId: unboundRun, threadId },
      shadow: extractShadowItemMetadata(makeFileChangeItem("fc:b", unboundRun)),
    });
    tracker.observeTurn({
      runId: unboundRun,
      segment: "initial",
      providerTurn: makeProviderTurn("pt:u"),
    });
    tracker.settle({ runId: unboundRun, status: "completed", childrenRunning: false });
    expect(tracker.hasEligibleRun(unboundRun)).toBe(false);

    // A failed command no longer rules the run out; it only sets the label.
    const failedCmdRun = RunId.make("run:failed-cmd");
    tracker.start({ runId: failedCmdRun, threadId, humanOrigin: true, restartContinuation: false });
    tracker.observeItem({
      threadId,
      deliveredRunId: failedCmdRun,
      item: { id: "fc:c", type: "file_change", runId: failedCmdRun, threadId },
      shadow: extractShadowItemMetadata(makeFileChangeItem("fc:c", failedCmdRun)),
    });
    tracker.observeItem({
      threadId,
      deliveredRunId: failedCmdRun,
      item: { id: "cmd:1", type: "command_execution", runId: failedCmdRun, threadId },
      shadow: {
        status: "completed",
        hasParentItem: false,
        nonExecuted: false,
        commandFailed: true,
      },
    });
    tracker.observeTurn({
      runId: failedCmdRun,
      segment: "initial",
      providerTurn: makeProviderTurn("pt:c"),
    });
    tracker.settle({ runId: failedCmdRun, status: "completed", childrenRunning: false });
    expect(tracker.takeEligiblePriorRun(failedCmdRun, threadId)).toEqual({
      slice: "file_change",
      hadFailedStep: true,
    });
  });

  it.each<{
    readonly name: string;
    readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly slice: "file_change" | "app_action" | undefined;
  }>([
    {
      name: "an app change with a receipt",
      items: [
        makeToolItem("t:read", run1, APP_CALL, { status: "ok", text: "3 events" }),
        makeToolItem("t:write", run1, APP_CALL, RECEIPT),
      ],
      slice: "app_action",
    },
    {
      name: "a receipt in Claude's text blocks",
      items: [
        makeToolItem("t:1", run1, APP_CALL, [{ type: "text", text: JSON.stringify(RECEIPT) }]),
      ],
      slice: "app_action",
    },
    {
      name: "an applied canvas edit from Codex",
      items: [makeToolItem("t:1", run1, "t3-code.agent_native_update_elements", { applied: true })],
      slice: "app_action",
    },
    {
      name: "a refused canvas edit",
      items: [
        makeToolItem("t:1", run1, "t3-code.agent_native_update_elements", { applied: false }),
      ],
      slice: undefined,
    },
    {
      name: "only reading an app",
      items: [makeToolItem("t:1", run1, APP_CALL, { status: "ok", text: "3 events" })],
      slice: undefined,
    },
    {
      name: "a change waiting for approval",
      items: [makeToolItem("t:1", run1, APP_CALL, { ...RECEIPT, status: "needs_approval" })],
      slice: undefined,
    },
    {
      name: "an undone change",
      items: [makeToolItem("t:1", run1, APP_CALL, RECEIPT, { receiptUndone: true })],
      slice: undefined,
    },
    { name: "no app and no edit", items: [], slice: undefined },
    {
      name: "an unrelated tool that returns a receipt",
      items: [makeToolItem("t:1", run1, "mcp__other__save", RECEIPT)],
      slice: undefined,
    },
    {
      name: "a mod install beside an app change",
      items: [
        makeToolItem("t:1", run1, APP_CALL, RECEIPT),
        makeToolItem("t:2", run1, "mcp__t3-code__app_install_mod", { status: "ok" }),
      ],
      slice: undefined,
    },
    {
      name: "a file edit beside an app change",
      items: [makeFileChangeItem("fc:1", run1), makeToolItem("t:1", run1, APP_CALL, RECEIPT)],
      slice: "file_change",
    },
    {
      name: "a file edit beside a Codex app call",
      items: [
        makeFileChangeItem("fc:1", run1),
        makeToolItem("t:1", run1, "t3-code.agent_native_app_call", { status: "ok" }),
      ],
      slice: "file_change",
    },
  ])("puts a run with $name in slice $slice", ({ items, slice }) => {
    const tracker = new PrecisionShadowTracker();
    tracker.start({ runId: run1, threadId, humanOrigin: true, restartContinuation: false });
    for (const item of items) {
      tracker.observeItem({
        threadId,
        deliveredRunId: run1,
        item: { id: item.id, type: item.type, runId: run1, threadId },
        shadow: extractShadowItemMetadata(item),
      });
    }
    tracker.observeTurn({
      runId: run1,
      segment: "initial",
      providerTurn: makeProviderTurn("pt:1"),
    });
    tracker.settle({ runId: run1, status: "completed", childrenRunning: false });
    expect(tracker.takeEligiblePriorRun(run1, threadId)?.slice).toBe(slice);
  });

  const liveSliceFor = (items: ReadonlyArray<OrchestrationV2TurnItem>) => {
    const tracker = new PrecisionShadowTracker();
    tracker.start({ runId: run1, threadId, humanOrigin: true, restartContinuation: false });
    for (const item of items) {
      tracker.observeItem({
        threadId,
        deliveredRunId: run1,
        item: { id: item.id, type: item.type, runId: run1, threadId },
        shadow: extractShadowItemMetadata(item),
      });
    }
    tracker.observeTurn({
      runId: run1,
      segment: "initial",
      providerTurn: makeProviderTurn("pt:1"),
    });
    tracker.settle({ runId: run1, status: "completed", childrenRunning: false });
    return tracker.takeEligiblePriorRun(run1, threadId)?.slice;
  };

  const recordedTripleFor = (input: {
    readonly slice: PrecisionShadowSlice;
    readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  }): PrecisionReviewTriple | null => {
    const request = makeMessage("msg:1", run1, "Move lunch to 3 pm.");
    return extractPriorRunTriple({
      slice: input.slice,
      threadId,
      priorRunId: run1,
      priorUserMessageId: request.id,
      records: {
        messages: [request],
        turnItems: [makeUserItem("ui:1", run1, "msg:1", request.text), ...input.items],
      },
      nextMessageText: "It is at 5 on my calendar.",
    });
  };

  const replyItem = () => makeAssistantItem("ai:1", run1, "msg:a1", "I moved lunch to 3 pm.");

  it.each([
    "agent_native_app_call",
    "mcp__t3-code__agent_native_app_call",
    "mcp__t3_code__agent_native_app_call",
    " mcp__t3-code__agent_native_app_call ",
    "t3-code__agent_native_app_call",
    "t3-code.agent_native_app_call",
    "t3-code_agent_native_app_call",
    "t3-code-c26f2f1fb6fbbcc2_agent_native_app_call",
  ])("recognises an app change named %s, live and in stored records", (toolName) => {
    const change = makeToolItem("t:1", run1, toolName, RECEIPT);
    expect(liveSliceFor([change])).toBe("app_action");
    expect(recordedTripleFor({ slice: "app_action", items: [change, replyItem()] })).toEqual([
      "Move lunch to 3 pm.",
      "I moved lunch to 3 pm.",
      "It is at 5 on my calendar.",
    ]);
  });

  it("keeps a failed app attempt in the ordering check under an OpenCode name", () => {
    const change = makeToolItem("t:1", run1, "t3-code_agent_native_app_call", RECEIPT);
    const failed = makeToolItem(
      "t:2",
      run1,
      "t3-code-c26f2f1fb6fbbcc2_agent_native_app_call",
      { status: "error" },
      { status: "failed", ordinal: 4 },
    );
    expect(
      recordedTripleFor({ slice: "app_action", items: [change, replyItem(), failed] }),
    ).toBeNull();
    expect(
      recordedTripleFor({
        slice: "app_action",
        items: [change, { ...failed, ordinal: 3 }, { ...replyItem(), ordinal: 4 }],
      }),
    ).not.toBeNull();
  });

  it.each([
    { name: "a store get", toolName: "t3-code_agent_native_app_get" },
    { name: "an install", toolName: "t3-code-c26f2f1fb6fbbcc2_app_install_mod" },
    { name: "a mod tool", toolName: "t3-code_agent_native_apply_source" },
    { name: "a mod removal", toolName: "mcp__t3-code__app_remove_mod" },
    { name: "a mod removal under Pi's alias", toolName: "mcp__t3_code__app_remove_mod" },
    { name: "a publish", toolName: "t3-code_app_open_publish_mod" },
    { name: "a publish of an app", toolName: "t3-code-c26f2f1fb6fbbcc2_app_open_publish_app" },
  ])("excludes a run with $name beside a file edit", ({ toolName }) => {
    const items = [
      makeFileChangeItem("fc:1", run1),
      makeToolItem("t:1", run1, toolName, { status: "ok" }),
    ];
    expect(liveSliceFor(items)).toBeUndefined();
  });

  it.each([
    "mcp__other__agent_native_app_call",
    "other.agent_native_app_call",
    "acme_agent_native_app_call",
    "t3-code-web_agent_native_app_call",
    "my-t3-code_agent_native_app_call",
    "t3-code-C26F2F1FB6FBBCC2_agent_native_app_call",
    "t3-code-c26f2f1fb6fbbcc_agent_native_app_call",
    "t3-code-c26f2f1fb6fbbcc22_agent_native_app_call",
    "t3-code-g26f2f1fb6fbbcc2_agent_native_app_call",
    "mcp__t3-code.agent_native_app_call",
    "t3_code_agent_native_app_call",
    "mcp__t3-code-c26f2f1fb6fbbcc2_agent_native_app_call",
    "t3-code__agent_native_app_call_extra",
  ])("does not take a foreign or malformed name for ours: %s", (toolName) => {
    const change = makeToolItem("t:1", run1, toolName, RECEIPT);
    expect(liveSliceFor([change])).toBeUndefined();
    expect(recordedTripleFor({ slice: "app_action", items: [change, replyItem()] })).toBeNull();
  });

  it("still counts a plain file edit by itself, live and in stored records", () => {
    const edit = makeFileChangeItem("fc:1", run1);
    expect(liveSliceFor([edit])).toBe("file_change");
    expect(recordedTripleFor({ slice: "file_change", items: [edit, replyItem()] })).toEqual([
      "Move lunch to 3 pm.",
      "I moved lunch to 3 pm.",
      "It is at 5 on my calendar.",
    ]);
  });

  it("extracts an app change only when a final reply follows it and it still stands", () => {
    const request = makeMessage("msg:1", run1, "Move lunch to 3 pm.");
    const extract = (items: ReadonlyArray<OrchestrationV2TurnItem>) =>
      extractPriorRunTriple({
        slice: "app_action",
        threadId,
        priorRunId: run1,
        priorUserMessageId: request.id,
        records: {
          messages: [request],
          turnItems: [makeUserItem("ui:1", run1, "msg:1", request.text), ...items],
        },
        nextMessageText: "It is at 5 on my calendar.",
      });
    const reply = makeAssistantItem("ai:1", run1, "msg:a1", "I moved lunch to 3 pm.");
    const change = makeToolItem("t:1", run1, APP_CALL, RECEIPT);

    expect(extract([change, reply])).toEqual([
      request.text,
      "I moved lunch to 3 pm.",
      "It is at 5 on my calendar.",
    ]);
    expect(extract([reply])).toBeNull();
    expect(extract([{ ...change, ordinal: 4 }, reply])).toBeNull();
    expect(extract([{ ...change, receiptUndone: true }, reply])).toBeNull();
    expect(extract([change, makeFileChangeItem("fc:1", run1), reply])).toBeNull();
  });

  it("gates immediate human next turns and skips queued, steered, fresh, and automation turns", () => {
    const thread = {
      id: threadId,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    };
    const priorRun = makeRun("run:1", 1, "msg:1", { completedAt: at(12_000) });
    const nextRun = makeRun("run:2", 2, "msg:2", {
      status: "starting",
      requestedAt: at(15_000),
      completedAt: null,
    });
    const nextMsg = makeMessage("msg:2", run2, "You entered 2.1 seconds, I asked for 1.2 seconds.");
    const nextUserItem = makeUserItem("ui:2", run2, "msg:2", nextMsg.text);

    expect(
      findEligibleImmediatePriorRun({
        thread,
        runs: [priorRun, nextRun],
        currentRun: nextRun,
        currentAttempt: { reason: "initial" },
        currentRunTurnItems: [nextUserItem],
        currentMessage: nextMsg,
      }),
    ).toEqual({ priorRunId: run1, priorUserMessageId: MessageId.make("msg:1") });

    // Queued before prior run finished -> skip.
    expect(
      findEligibleImmediatePriorRun({
        thread,
        runs: [priorRun, { ...nextRun, requestedAt: at(11_000) }],
        currentRun: { ...nextRun, requestedAt: at(11_000) },
        currentAttempt: { reason: "initial" },
        currentRunTurnItems: [nextUserItem],
        currentMessage: nextMsg,
      }),
    ).toBeUndefined();

    // Queued intent -> skip.
    expect(
      findEligibleImmediatePriorRun({
        thread,
        runs: [priorRun, nextRun],
        currentRun: nextRun,
        currentAttempt: { reason: "initial" },
        currentRunTurnItems: [{ ...nextUserItem, inputIntent: "queued_turn" }],
        currentMessage: nextMsg,
      }),
    ).toBeUndefined();

    // Automation / agent / scheduled / slash command -> skip.
    for (const override of [
      { createdBy: "agent" as const, creationSource: "mcp" as const },
      { scheduledTaskId: "sched:1" as never },
      { text: "/compact" },
    ]) {
      const badMsg = makeMessage("msg:2", run2, nextMsg.text, override);
      expect(
        findEligibleImmediatePriorRun({
          thread,
          runs: [priorRun, nextRun],
          currentRun: nextRun,
          currentAttempt: { reason: "initial" },
          currentRunTurnItems: [nextUserItem],
          currentMessage: badMsg,
        }),
      ).toBeUndefined();
    }

    // Rolled-back or failed prior run -> skip.
    expect(
      findEligibleImmediatePriorRun({
        thread,
        runs: [{ ...priorRun, status: "failed" }, nextRun],
        currentRun: nextRun,
        currentAttempt: { reason: "initial" },
        currentRunTurnItems: [nextUserItem],
        currentMessage: nextMsg,
      }),
    ).toBeUndefined();
  });

  it("extracts bound prior triples including textOmitted assistant messages and rejects commentary-only replies", () => {
    const priorMsg = makeMessage(
      "msg:1",
      run1,
      "Set the intro logo bounce to run 1.2 seconds at 60 fps.",
    );
    const assistantMsg = makeMessage(
      "msg:a1",
      run1,
      "I updated the logo bounce animation timing to 2.1 seconds at 60 fps.",
      { role: "assistant", createdBy: "agent", creationSource: "provider" },
    );

    const extracted = extractPriorRunTriple({
      slice: "file_change",
      threadId,
      priorRunId: run1,
      priorUserMessageId: priorMsg.id,
      records: {
        messages: [priorMsg, assistantMsg],
        turnItems: [
          makeUserItem("ui:1", run1, "msg:1", priorMsg.text),
          makeFileChangeItem("fc:1", run1),
          makeAssistantItem("ai:1", run1, "msg:a1", "", { textOmitted: true }),
        ],
      },
      nextMessageText: "You entered 2.1 seconds, I asked for 1.2 seconds.",
    });
    expect(extracted).toEqual([
      priorMsg.text,
      assistantMsg.text,
      "You entered 2.1 seconds, I asked for 1.2 seconds.",
    ]);

    // Assistant commentary only (no final answer after edit) -> skip.
    expect(
      extractPriorRunTriple({
        slice: "file_change",
        threadId,
        priorRunId: run1,
        priorUserMessageId: priorMsg.id,
        records: {
          messages: [priorMsg, assistantMsg],
          turnItems: [
            makeUserItem("ui:1", run1, "msg:1", priorMsg.text),
            makeFileChangeItem("fc:1", run1),
            makeAssistantItem("ai:1", run1, "msg:a1", assistantMsg.text, { phase: "commentary" }),
          ],
        },
        nextMessageText: "You entered 2.1 seconds, I asked for 1.2 seconds.",
      }),
    ).toBeNull();
  });
});

describe("ProviderTurnAnalytics shadow integration", () => {
  const threadId = ThreadId.make("thread:shadow");
  const run1 = RunId.make("run:1");
  const followUp = {
    followUpRunId: RunId.make("run:2"),
    followUpModel: MODEL_SELECTION.model,
    priorModel: MODEL_SELECTION.model,
  };

  const makeHarness = (options: {
    readonly serverMode: ServerConfig.RuntimeMode;
    readonly buildOrigin: ServerConfig.BuildOrigin;
    readonly consentRef: Ref.Ref<boolean>;
    readonly precisionModel?: PrecisionModel;
  }) =>
    Effect.gen(function* () {
      const recorded = yield* Ref.make<
        ReadonlyArray<{
          readonly event: string;
          readonly properties: Readonly<Record<string, unknown>> | undefined;
          readonly options: { readonly anonymous?: boolean } | undefined;
        }>
      >([]);
      const shadowEmitted = yield* Deferred.make<void>();
      const analyticsService = AnalyticsService.AnalyticsService.of({
        isEnabled: Ref.get(options.consentRef),
        record: (event, properties, recordOptions) =>
          Ref.update(recorded, (current) => [
            ...current,
            { event, properties, options: recordOptions },
          ]).pipe(
            Effect.tap(() =>
              event === PRECISION_SHADOW_EVENT
                ? Deferred.succeed(shadowEmitted, undefined).pipe(Effect.asVoid)
                : Effect.void,
            ),
            Effect.as(true),
          ),
        flush: Effect.void,
        recordOwners: () => Effect.void,
        recordingConfig: Effect.succeed(null),
      });
      const turnAnalytics = yield* makeProviderTurnAnalytics({
        buildOrigin: options.buildOrigin,
        precisionModel: options.precisionModel ?? NO_MODEL,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(AnalyticsService.AnalyticsService, analyticsService),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed([] as ReadonlyArray<ServerProvider>),
            }),
            Layer.mock(ServerConfig.ServerConfig)({
              mode: options.serverMode,
            } as ServerConfig.ServerConfig["Service"]),
          ),
        ),
      );
      return { turnAnalytics, recorded, shadowEmitted };
    });

  const priorContext = (runId: RunId): ProviderTurnAnalyticsContext => ({
    runId,
    threadId,
    modelSelection: MODEL_SELECTION,
    origin: { createdBy: "user", creationSource: "web", scheduled: false, subagent: false },
    segment: "initial",
  });

  const runPriorEdit = Effect.fn("PrecisionShadowReview.test.runPriorEdit")(function* (
    turnAnalytics: Effect.Success<ReturnType<typeof makeProviderTurnAnalytics>>,
    runId: RunId,
    work: OrchestrationV2TurnItem = makeFileChangeItem(`fc:${runId}`, runId),
  ) {
    const ctx = priorContext(runId);
    yield* turnAnalytics.runStarted({ runId, driver: "claudeAgent", context: ctx });
    yield* turnAnalytics.turnItemObserved({
      threadId,
      deliveredRunId: runId,
      item: { id: work.id, type: work.type, runId, threadId },
      shadow: extractShadowItemMetadata(work),
    });
    yield* turnAnalytics.turnCompleted({
      driver: "claudeAgent",
      providerTurn: makeProviderTurn(`pt:${runId}`),
      context: ctx,
    });
    yield* turnAnalytics.runSettled({
      runId,
      status: "completed",
      completedAt: at(2_000),
      childrenRunning: false,
    });
  });

  it.effect.each([
    { scored: null, outcome: "value_mismatch", modelVersion: PRECISION_REVIEW_MODEL_VERSION },
    { scored: { fired: true, version: "v1" }, outcome: "value_mismatch", modelVersion: "v1" },
    { scored: { fired: false, version: "v1" }, outcome: "abstain", modelVersion: "v1" },
  ])(
    "emits one anonymous closed-enum event naming the model that scored: $modelVersion $outcome",
    ({ scored, outcome, modelVersion }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const consentRef = yield* Ref.make(true);
          const { turnAnalytics, recorded, shadowEmitted } = yield* makeHarness({
            serverMode: "desktop",
            buildOrigin: "team-dmg",
            consentRef,
            precisionModel: { score: () => Effect.succeed(scored) },
          });

          yield* runPriorEdit(turnAnalytics, run1);

          let loadCalls = 0;
          const priorMsg = makeMessage(
            "msg:1",
            run1,
            "Set the intro logo bounce to run 1.2 seconds at 60 fps.",
          );
          const assistantMsg = makeMessage(
            "msg:a1",
            run1,
            "I updated the logo bounce animation timing to 2.1 seconds at 60 fps.",
            { role: "assistant", createdBy: "agent", creationSource: "provider" },
          );

          yield* turnAnalytics.nextHumanTurnStarted(() => ({
            ...followUp,
            threadId,
            priorRunId: run1,
            priorUserMessageId: priorMsg.id,
            nextMessageText: "You entered 2.1 seconds, I asked for 1.2 seconds.",
            loadPriorRun: () =>
              Effect.sync(() => {
                loadCalls += 1;
                return {
                  messages: [priorMsg, assistantMsg],
                  turnItems: [
                    makeUserItem("ui:1", run1, "msg:1", priorMsg.text),
                    makeFileChangeItem("fc:1", run1),
                    makeAssistantItem("ai:1", run1, "msg:a1", assistantMsg.text),
                  ],
                };
              }),
          }));

          yield* TestClock.adjust(PrecisionFollowUp.NEXT_STEP_LIMIT_MS);
          yield* Deferred.await(shadowEmitted);
          expect(loadCalls).toBe(1);

          const shadowEvents = (yield* Ref.get(recorded)).filter(
            (entry) => entry.event === PRECISION_SHADOW_EVENT,
          );
          expect(shadowEvents).toEqual([
            {
              event: PRECISION_SHADOW_EVENT,
              properties: {
                outcome,
                slice: "file_change",
                modelVersion,
                hadFailedStep: false,
                workApp: "other",
                activity: "edit",
                nextStep: "other",
              },
              options: { anonymous: true },
            },
          ]);

          // An ordinary turn without an eligible prior marker never triggers a read.
          yield* turnAnalytics.nextHumanTurnStarted(() => ({
            ...followUp,
            threadId,
            priorRunId: RunId.make("run:unmarked"),
            priorUserMessageId: priorMsg.id,
            nextMessageText: "Still broken.",
            loadPriorRun: () =>
              Effect.sync(() => {
                loadCalls += 1;
                return null;
              }),
          }));
          expect(loadCalls).toBe(1);
        }),
      ),
  );

  it.effect("reports an app change under its own slice with the three follow-up labels", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { turnAnalytics, recorded, shadowEmitted } = yield* makeHarness({
          serverMode: "desktop",
          buildOrigin: "team-dmg",
          consentRef: yield* Ref.make(true),
          precisionModel: { score: () => Effect.succeed({ fired: false, version: "v1" }) },
        });
        const change = makeToolItem("t:1", run1, APP_CALL, RECEIPT, {
          input: { appId: "calendar" },
        });
        yield* runPriorEdit(turnAnalytics, run1, change);
        const request = makeMessage("msg:1", run1, "Move the team lunch to 3 pm on Friday.");
        yield* turnAnalytics.nextHumanTurnStarted(() => ({
          ...followUp,
          threadId,
          priorRunId: run1,
          priorUserMessageId: request.id,
          nextMessageText: "The lunch is still at 5 on my calendar.",
          loadPriorRun: (slice: PrecisionShadowSlice) =>
            Effect.succeed({
              messages: [request],
              turnItems: [
                makeUserItem("ui:1", run1, "msg:1", request.text),
                ...(slice === "app_action" ? [change] : []),
                makeAssistantItem("ai:1", run1, "msg:a1", "I moved the team lunch to 3 pm."),
              ],
            }),
        }));
        yield* turnAnalytics.runStarted({
          runId: RunId.make("run:3"),
          driver: "claudeAgent",
          context: priorContext(RunId.make("run:3")),
        });
        yield* TestClock.adjust(PrecisionFollowUp.NEXT_STEP_LIMIT_MS);
        yield* Deferred.await(shadowEmitted);
        expect(
          (yield* Ref.get(recorded)).filter((entry) => entry.event === PRECISION_SHADOW_EVENT),
        ).toEqual([
          {
            event: PRECISION_SHADOW_EVENT,
            properties: {
              outcome: "abstain",
              slice: "app_action",
              modelVersion: "v1",
              hadFailedStep: false,
              workApp: "calendar-2",
              activity: "other",
              nextStep: "kept_chatting",
            },
            options: { anonymous: true },
          },
        ]);
      }),
    ),
  );

  it.effect("counts a turn that edits files and changes an app once, as file_change", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { turnAnalytics, recorded, shadowEmitted } = yield* makeHarness({
          serverMode: "desktop",
          buildOrigin: "team-dmg",
          consentRef: yield* Ref.make(true),
          precisionModel: { score: () => Effect.succeed({ fired: false, version: "v1" }) },
        });
        const fileEdit = makeFileChangeItem("fc:1", run1);
        const appChange = makeToolItem("t:1", run1, APP_CALL, RECEIPT, {
          input: { appId: "calendar" },
        });
        const ctx = priorContext(run1);
        yield* turnAnalytics.runStarted({ runId: run1, driver: "claudeAgent", context: ctx });
        for (const work of [fileEdit, appChange]) {
          yield* turnAnalytics.turnItemObserved({
            threadId,
            deliveredRunId: run1,
            item: { id: work.id, type: work.type, runId: run1, threadId },
            shadow: extractShadowItemMetadata(work),
          });
        }
        yield* turnAnalytics.turnCompleted({
          driver: "claudeAgent",
          providerTurn: makeProviderTurn(`pt:${run1}`),
          context: ctx,
        });
        yield* turnAnalytics.runSettled({
          runId: run1,
          status: "completed",
          completedAt: at(2_000),
          childrenRunning: false,
        });

        const request = makeMessage("msg:1", run1, "Update the helper and move lunch to 3 pm.");
        yield* turnAnalytics.nextHumanTurnStarted(() => ({
          ...followUp,
          threadId,
          priorRunId: run1,
          priorUserMessageId: request.id,
          nextMessageText: "Lunch is still at 5 pm.",
          loadPriorRun: () =>
            Effect.succeed({
              messages: [request],
              turnItems: [
                makeUserItem("ui:1", run1, "msg:1", request.text),
                fileEdit,
                appChange,
                makeAssistantItem("ai:1", run1, "msg:a1", "I updated the helper and moved lunch."),
              ],
            }),
        }));
        yield* TestClock.adjust(PrecisionFollowUp.NEXT_STEP_LIMIT_MS);
        yield* Deferred.await(shadowEmitted);
        expect(
          (yield* Ref.get(recorded)).filter((entry) => entry.event === PRECISION_SHADOW_EVENT),
        ).toEqual([
          {
            event: PRECISION_SHADOW_EVENT,
            properties: {
              outcome: "abstain",
              slice: "file_change",
              modelVersion: "v1",
              hadFailedStep: false,
              workApp: "calendar-2",
              activity: "edit",
              nextStep: "other",
            },
            options: { anonymous: true },
          },
        ]);
      }),
    ),
  );

  it.effect(
    "never reads or scores when buildOrigin is not team-dmg, mode is not desktop, or consent is off",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const scenarios: ReadonlyArray<{
            readonly serverMode: ServerConfig.RuntimeMode;
            readonly buildOrigin: ServerConfig.BuildOrigin;
            readonly consent: boolean;
          }> = [
            { serverMode: "desktop", buildOrigin: "local", consent: true },
            { serverMode: "desktop", buildOrigin: "proof", consent: true },
            { serverMode: "web", buildOrigin: "team-dmg", consent: true },
            { serverMode: "desktop", buildOrigin: "team-dmg", consent: false },
          ];

          let scoreCount = 0;
          const countingModel: PrecisionModel = {
            score: () =>
              Effect.sync(() => {
                scoreCount += 1;
                return null;
              }),
          };
          for (const scenario of scenarios) {
            let readCount = 0;
            const consentRef = yield* Ref.make(scenario.consent);
            const { turnAnalytics, recorded } = yield* makeHarness({
              serverMode: scenario.serverMode,
              buildOrigin: scenario.buildOrigin,
              consentRef,
              precisionModel: countingModel,
            });
            yield* runPriorEdit(turnAnalytics, run1);
            // Enabling analytics later must never resurrect an opted-out edit.
            yield* Ref.set(consentRef, true);
            yield* turnAnalytics.nextHumanTurnStarted(() => {
              readCount += 1;
              return {
                ...followUp,
                threadId,
                priorRunId: run1,
                priorUserMessageId: MessageId.make("msg:1"),
                nextMessageText: "You entered 2.1 seconds, I asked for 1.2 seconds.",
                loadPriorRun: () =>
                  Effect.sync(() => {
                    readCount += 1;
                    return null;
                  }),
              };
            });
            yield* Ref.set(consentRef, scenario.consent);
            // Also verify direct evaluator enforces the same pre-read gate synchronously.
            const direct = yield* evaluateAndRecordPrecisionShadow({
              slice: "file_change",
              hadFailedStep: false,
              serverMode: scenario.serverMode,
              buildOrigin: scenario.buildOrigin,
              model: countingModel,
              analytics: AnalyticsService.AnalyticsService.of({
                isEnabled: Ref.get(consentRef),
                record: () => Effect.succeed(true),
                flush: Effect.void,
                recordOwners: () => Effect.void,
                recordingConfig: Effect.succeed(null),
              }),
              candidate: {
                threadId,
                priorRunId: run1,
                priorUserMessageId: MessageId.make("msg:1"),
                nextMessageText: "You entered 2.1 seconds, I asked for 1.2 seconds.",
                loadPriorRun: () =>
                  Effect.sync(() => {
                    readCount += 1;
                    return null;
                  }),
              },
            });
            expect(direct).toBeNull();
            expect(readCount).toBe(0);
            expect(scoreCount).toBe(0);
            expect(
              (yield* Ref.get(recorded)).filter((entry) => entry.event === PRECISION_SHADOW_EVENT),
            ).toHaveLength(0);
          }
        }),
      ),
  );

  it.effect("re-checks consent before emission and suppresses non-English turns", () =>
    Effect.gen(function* () {
      const recorded: Array<unknown> = [];
      const consentRef = yield* Ref.make(true);
      const analytics = AnalyticsService.AnalyticsService.of({
        isEnabled: Ref.get(consentRef),
        record: (event, properties, options) =>
          Effect.sync(() => {
            recorded.push({ event, properties, options });
            return true;
          }),
        flush: Effect.void,
        recordOwners: () => Effect.void,
        recordingConfig: Effect.succeed(null),
      });

      const priorMsg = makeMessage(
        "msg:1",
        run1,
        "Set the intro logo bounce to run 1.2 seconds at 60 fps.",
      );
      const assistantMsg = makeMessage(
        "msg:a1",
        run1,
        "I updated the logo bounce animation timing to 2.1 seconds at 60 fps.",
        { role: "assistant", createdBy: "agent", creationSource: "provider" },
      );

      // Consent flips off while the background read is running -> must not emit.
      const revoked = yield* evaluateAndRecordPrecisionShadow({
        slice: "file_change",
        hadFailedStep: false,
        serverMode: "desktop",
        buildOrigin: "team-dmg",
        analytics,
        model: NO_MODEL,
        candidate: {
          threadId,
          priorRunId: run1,
          priorUserMessageId: priorMsg.id,
          nextMessageText: "You entered 2.1 seconds, I asked for 1.2 seconds.",
          loadPriorRun: () =>
            Ref.set(consentRef, false).pipe(
              Effect.as({
                messages: [priorMsg, assistantMsg],
                turnItems: [
                  makeUserItem("ui:1", run1, "msg:1", priorMsg.text),
                  makeFileChangeItem("fc:1", run1),
                  makeAssistantItem("ai:1", run1, "msg:a1", assistantMsg.text),
                ],
              }),
            ),
        },
      });
      expect(revoked).toBeNull();
      expect(recorded).toHaveLength(0);

      // Non-English follow-up with consent on -> never scores or emits.
      yield* Ref.set(consentRef, true);
      const nonEnglish = yield* evaluateAndRecordPrecisionShadow({
        slice: "file_change",
        hadFailedStep: false,
        serverMode: "desktop",
        buildOrigin: "team-dmg",
        analytics,
        model: NO_MODEL,
        candidate: {
          threadId,
          priorRunId: run1,
          priorUserMessageId: priorMsg.id,
          nextMessageText: "Todavía muestra 2.1 segundos, pero pedí 1.2 segundos.",
          loadPriorRun: () =>
            Effect.succeed({
              messages: [priorMsg, assistantMsg],
              turnItems: [
                makeUserItem("ui:1", run1, "msg:1", priorMsg.text),
                makeFileChangeItem("fc:1", run1),
                makeAssistantItem("ai:1", run1, "msg:a1", assistantMsg.text),
              ],
            }),
        },
      });
      expect(nonEnglish).toBeNull();
      expect(recorded).toHaveLength(0);
    }),
  );

  describe("turns with a failed step", () => {
    type Driver = "claudeAgent" | "codex";
    const request = "Set the intro logo bounce to run 1.2 seconds at 60 fps.";
    const reply = "I updated the logo bounce animation timing to 1.2 seconds at 60 fps.";
    const nextMessage = "Thanks, now make the logo a little larger too.";
    const REFUSED =
      "The user doesn't want to proceed with this tool use. The tool use was rejected.";

    const base = (id: string, ordinal: number) => ({
      id: TurnItemId.make(id),
      threadId,
      runId: run1,
      nodeId: NodeId.make(`node:${run1}`),
      providerThreadId: ProviderThreadId.make("provider-thread:1"),
      providerTurnId: ProviderTurnId.make("turn:1"),
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      title: null,
      startedAt: at(1_100),
      completedAt: at(1_200),
      updatedAt: at(1_200),
    });

    // As each adapter stores the step: Codex has exit codes, declines and changed paths; Claude
    // has none of those, and its error text lands in the command output or the edit's diff.
    const command = (driver: Driver, id: string, ordinal: number, ok: boolean) =>
      ({
        ...base(id, ordinal),
        type: "command_execution",
        input: "npm test",
        status: ok ? "completed" : "failed",
        output: ok ? "1 passed" : "1 failed",
        ...(driver === "codex" ? { exitCode: ok ? 0 : 1 } : {}),
      }) satisfies OrchestrationV2TurnItem;
    const edit = (driver: Driver, id: string, ordinal: number, ok: boolean) =>
      makeFileChangeItem(id, run1, {
        ordinal,
        status: ok ? "completed" : "failed",
        ...(ok
          ? driver === "codex"
            ? { changes: [{ operation: "update", path: "src/animation.ts" }] }
            : {}
          : { diffStr: driver === "codex" ? "" : "String to replace not found in file." }),
      });
    const refused = (driver: Driver, id: string, ordinal: number, how: "meta" | "text") =>
      ({
        ...command(driver, id, ordinal, false),
        ...(driver === "codex"
          ? { status: "cancelled", toolNonExecutionKind: "declined" }
          : how === "meta"
            ? { toolNonExecutionKind: "user-rejected", output: REFUSED }
            : { output: REFUSED }),
      }) satisfies OrchestrationV2TurnItem;
    const appCall = (id: string, ordinal: number, ok: boolean) =>
      makeToolItem(id, run1, APP_CALL, ok ? RECEIPT : "Calendar is not reachable.", {
        ordinal,
        status: ok ? "completed" : "failed",
      });
    const approval = (id: string, ordinal: number) =>
      ({
        ...base(id, ordinal),
        type: "approval_request",
        status: "failed",
        requestId: RuntimeRequestId.make("request:1"),
        requestKind: "command",
      }) as OrchestrationV2TurnItem;

    /** What the tracker marks while the run streams, and what the stored records then allow. */
    const judge = (
      slice: PrecisionShadowSlice,
      work: ReadonlyArray<OrchestrationV2TurnItem>,
      replyOrdinal = 9,
    ) => {
      const user = makeUserItem("ui:1", run1, "msg:1", request);
      const assistant = makeAssistantItem("ai:1", run1, "msg:a1", reply, {
        ordinal: replyOrdinal,
      });
      const tracker = new PrecisionShadowTracker();
      tracker.start({ runId: run1, threadId, humanOrigin: true, restartContinuation: false });
      for (const item of [user, ...work, assistant]) {
        tracker.observeItem({
          threadId,
          deliveredRunId: run1,
          item: { id: item.id, type: item.type, runId: run1, threadId },
          shadow: extractShadowItemMetadata(item),
        });
      }
      tracker.observeTurn({
        runId: run1,
        segment: "initial",
        providerTurn: makeProviderTurn("pt:1"),
      });
      tracker.settle({ runId: run1, status: "completed", childrenRunning: false });
      const marker = tracker.takeEligiblePriorRun(run1, threadId);
      const extracted = extractPriorRunTriple({
        slice: marker?.slice ?? slice,
        threadId,
        priorRunId: run1,
        priorUserMessageId: MessageId.make("msg:1"),
        // The stored read has no commands, as in ProviderTurnStartService.
        records: {
          messages: [makeMessage("msg:1", run1, request)],
          turnItems: [user, ...work, assistant].filter(
            (item) => item.type !== "command_execution" && item.type !== "approval_request",
          ),
        },
        nextMessageText: nextMessage,
      });
      return { marker, extracted: extracted !== null };
    };

    describe.each(["claudeAgent", "codex"] as const)("%s", (driver) => {
      it.each<{
        readonly name: string;
        readonly slice: PrecisionShadowSlice;
        readonly work: ReadonlyArray<OrchestrationV2TurnItem>;
        readonly replyOrdinal?: number;
        /** undefined when the turn is left out. */
        readonly hadFailedStep: boolean | undefined;
        /** Left out by the stored records only, after the tracker kept it. */
        readonly leftOutByRecords?: true;
        /** The step is a command or an approval, which only the tracker sees. */
        readonly trackerOnly?: true;
      }>([
        {
          name: "a failed command, then fixed",
          slice: "file_change",
          work: [
            command(driver, "c:1", 2, false),
            edit(driver, "fc:1", 3, true),
            command(driver, "c:2", 4, true),
          ],
          hadFailedStep: true,
        },
        {
          name: "a clean turn",
          slice: "file_change",
          work: [edit(driver, "fc:1", 3, true), command(driver, "c:2", 4, true)],
          hadFailedStep: false,
        },
        {
          name: "a failed edit, then a successful one",
          slice: "file_change",
          work: [edit(driver, "fc:1", 2, false), edit(driver, "fc:2", 4, true)],
          hadFailedStep: true,
        },
        {
          name: "a turn whose only edit failed",
          slice: "file_change",
          work: [edit(driver, "fc:1", 2, false)],
          hadFailedStep: undefined,
        },
        {
          name: "a reply before the last failed edit",
          slice: "file_change",
          work: [edit(driver, "fc:1", 2, true), edit(driver, "fc:2", 10, false)],
          replyOrdinal: 9,
          hadFailedStep: undefined,
          leftOutByRecords: true,
        },
        {
          name: "a refused action with the not-run marker",
          slice: "file_change",
          work: [refused(driver, "c:1", 2, "meta"), edit(driver, "fc:1", 3, true)],
          hadFailedStep: undefined,
          trackerOnly: true,
        },
        {
          name: "a refused action with only the refusal text",
          slice: "file_change",
          work: [refused(driver, "c:1", 2, "text"), edit(driver, "fc:1", 3, true)],
          hadFailedStep: undefined,
          trackerOnly: true,
        },
        {
          name: "a refused edit",
          slice: "file_change",
          work: [
            driver === "codex"
              ? {
                  ...edit(driver, "fc:1", 2, false),
                  status: "cancelled",
                  toolNonExecutionKind: "declined",
                }
              : { ...edit(driver, "fc:1", 2, false), diffStr: REFUSED },
            edit(driver, "fc:2", 4, true),
          ],
          hadFailedStep: undefined,
        },
        {
          name: "an approval that failed",
          slice: "file_change",
          work: [approval("ap:1", 2), edit(driver, "fc:1", 3, true)],
          hadFailedStep: undefined,
          trackerOnly: true,
        },
        {
          name: "a clean Store app change",
          slice: "app_action",
          work: [appCall("t:1", 3, true)],
          hadFailedStep: false,
        },
        {
          name: "a failed command, then a Store app change",
          slice: "app_action",
          work: [command(driver, "c:1", 2, false), appCall("t:1", 3, true)],
          hadFailedStep: true,
        },
        {
          name: "a failed Store app call, then a successful one",
          slice: "app_action",
          work: [appCall("t:1", 2, false), appCall("t:2", 4, true)],
          hadFailedStep: true,
        },
        {
          name: "a turn whose only Store app call failed",
          slice: "app_action",
          work: [appCall("t:1", 2, false)],
          hadFailedStep: undefined,
        },
        {
          name: "a reply before the last failed Store app call",
          slice: "app_action",
          work: [appCall("t:1", 2, true), appCall("t:2", 10, false)],
          hadFailedStep: undefined,
          leftOutByRecords: true,
        },
        {
          name: "a refused Store app call",
          slice: "app_action",
          work: [
            driver === "codex"
              ? {
                  ...appCall("t:1", 2, false),
                  status: "cancelled",
                  toolNonExecutionKind: "declined",
                }
              : { ...appCall("t:1", 2, false), output: REFUSED },
            appCall("t:2", 4, true),
          ],
          hadFailedStep: undefined,
        },
      ])("$name", ({ slice, work, replyOrdinal, hadFailedStep, leftOutByRecords, trackerOnly }) => {
        const { marker, extracted } = judge(slice, work, replyOrdinal);
        if (hadFailedStep === undefined && leftOutByRecords !== true) {
          // Both checks leave it out on their own.
          expect(marker).toBeUndefined();
          if (trackerOnly !== true) expect(judgeRecordsOnly(slice, work, replyOrdinal)).toBe(false);
          return;
        }
        expect(marker).toEqual({ slice, hadFailedStep: hadFailedStep ?? true });
        expect(extracted).toBe(hadFailedStep !== undefined);
      });
    });

    /** Plays the turn through turn analytics as the ingestor reports it, then the follow-up. */
    const playThrough = Effect.fn("PrecisionShadowReview.test.playThrough")(function* (
      driver: Driver,
      work: ReadonlyArray<OrchestrationV2TurnItem>,
    ) {
      const { turnAnalytics, recorded } = yield* makeHarness({
        serverMode: "desktop",
        buildOrigin: "team-dmg",
        consentRef: yield* Ref.make(true),
      });
      const user = makeUserItem("ui:1", run1, "msg:1", request);
      const assistant = makeAssistantItem("ai:1", run1, "msg:a1", reply, { ordinal: 9 });
      const ctx = priorContext(run1);
      yield* turnAnalytics.runStarted({ runId: run1, driver, context: ctx });
      for (const item of [user, ...work, assistant]) {
        yield* turnAnalytics.turnItemObserved({
          threadId,
          deliveredRunId: run1,
          item: { id: item.id, type: item.type, runId: run1, threadId },
          shadow: extractShadowItemMetadata(item),
        });
      }
      yield* turnAnalytics.turnCompleted({
        driver,
        providerTurn: makeProviderTurn("pt:1"),
        context: ctx,
      });
      yield* turnAnalytics.runSettled({
        runId: run1,
        status: "completed",
        completedAt: at(2_000),
        childrenRunning: false,
      });
      yield* turnAnalytics.nextHumanTurnStarted(() => ({
        ...followUp,
        threadId,
        priorRunId: run1,
        priorUserMessageId: MessageId.make("msg:1"),
        nextMessageText: nextMessage,
        loadPriorRun: () =>
          Effect.succeed({
            messages: [
              makeMessage("msg:1", run1, request),
              makeMessage("msg:a1", run1, reply, {
                role: "assistant",
                createdBy: "agent",
                creationSource: "provider",
              }),
            ],
            turnItems: [user, ...work, assistant].filter(
              (item) => item.type !== "command_execution",
            ),
          }),
      }));
      yield* TestClock.adjust(PrecisionFollowUp.NEXT_STEP_LIMIT_MS);
      return (yield* Ref.get(recorded))
        .filter((entry) => entry.event === PRECISION_SHADOW_EVENT)
        .map((entry) => entry.properties);
    });

    describe.each(["claudeAgent", "codex"] as const)("%s through turn analytics", (driver) => {
      it.effect("sends a turn with a failed command it then fixed, labelled", () =>
        Effect.scoped(
          Effect.gen(function* () {
            const sent = yield* playThrough(driver, [
              command(driver, "c:1", 2, false),
              edit(driver, "fc:1", 3, true),
              command(driver, "c:2", 4, true),
            ]);
            expect(sent).toHaveLength(1);
            expect(sent[0]).toMatchObject({ slice: "file_change", hadFailedStep: true });
          }),
        ),
      );

      it.effect("sends a clean turn labelled without a failed step", () =>
        Effect.scoped(
          Effect.gen(function* () {
            const sent = yield* playThrough(driver, [edit(driver, "fc:1", 3, true)]);
            expect(sent).toHaveLength(1);
            expect(sent[0]).toMatchObject({ slice: "file_change", hadFailedStep: false });
          }),
        ),
      );

      it.effect("sends nothing for a turn with a refused step", () =>
        Effect.scoped(
          Effect.gen(function* () {
            const sent = yield* playThrough(driver, [
              refused(driver, "c:1", 2, "text"),
              edit(driver, "fc:1", 3, true),
            ]);
            expect(sent).toHaveLength(0);
          }),
        ),
      );
    });

    /** The stored-records check alone, for turns the tracker already left out. */
    const judgeRecordsOnly = (
      slice: PrecisionShadowSlice,
      work: ReadonlyArray<OrchestrationV2TurnItem>,
      replyOrdinal = 9,
    ) =>
      extractPriorRunTriple({
        slice,
        threadId,
        priorRunId: run1,
        priorUserMessageId: MessageId.make("msg:1"),
        records: {
          messages: [makeMessage("msg:1", run1, request)],
          turnItems: [
            makeUserItem("ui:1", run1, "msg:1", request),
            ...work,
            makeAssistantItem("ai:1", run1, "msg:a1", reply, { ordinal: replyOrdinal }),
          ].filter((item) => item.type !== "command_execution" && item.type !== "approval_request"),
        },
        nextMessageText: nextMessage,
      }) !== null;
  });
});

describe("follow-up signal through the real sender", () => {
  const threadId = ThreadId.make("thread:shadow");
  const run1 = RunId.make("run:1");
  const run2 = RunId.make("run:2");
  const request = "Set the intro logo bounce to run 1.2 seconds at 60 fps.";
  const reply = "I updated the logo bounce animation timing to 1.2 seconds at 60 fps.";
  const nextMessage = "Thanks, now make the logo a little larger too.";

  const context = (runId: RunId): ProviderTurnAnalyticsContext => ({
    runId,
    threadId,
    modelSelection: MODEL_SELECTION,
    origin: { createdBy: "user", creationSource: "web", scheduled: false, subagent: false },
    segment: "initial",
  });

  type Driver = "claudeAgent" | "codex";
  // As each adapter stores an edit: Codex also lists the changed paths.
  const edit = (driver: Driver, id: string, status: "running" | "completed") =>
    makeFileChangeItem(id, run1, {
      status,
      ordinal: 4,
      ...(driver === "codex"
        ? { changes: [{ operation: "update", path: "src/animation.ts" }] }
        : {}),
    });

  /** The item updates one turn streams, in order, and the records stored for it. */
  const turn = (driver: Driver, work: ReadonlyArray<OrchestrationV2TurnItem>) => {
    const user = makeUserItem("ui:1", run1, "msg:1", request);
    const assistant = makeAssistantItem("ai:1", run1, "msg:a1", reply, { ordinal: 9 });
    return {
      driver,
      updates: [user, ...work, assistant],
      records: {
        messages: [
          makeMessage("msg:1", run1, request),
          makeMessage("msg:a1", run1, reply, {
            role: "assistant",
            createdBy: "agent",
            creationSource: "provider",
          }),
        ],
        // The store keeps each item's last update.
        turnItems: [...new Map([user, ...work, assistant].map((item) => [item.id, item])).values()],
      },
    };
  };
  type Turn = ReturnType<typeof turn>;

  const cleanEdit = (driver: Driver) =>
    turn(driver, [edit(driver, "fc:1", "running"), edit(driver, "fc:1", "completed")]);

  const receiver = () => {
    const sent: Array<string> = [];
    const client = HttpClient.make((request) => {
      const body =
        request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
      if (body.includes(PRECISION_SHADOW_EVENT)) sent.push(body);
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })),
      );
    });
    return { sent, client };
  };

  /** One run of the app against a data folder that outlives it. */
  const runApp = <A, E>(
    app: {
      readonly baseDir: string;
      readonly client: HttpClient.HttpClient;
      readonly env: NodeJS.ProcessEnv;
      /** Records each follow-up signal handed to analytics and when analytics shut down. */
      readonly log?: Array<string>;
    },
    body: (
      turnAnalytics: Effect.Success<ReturnType<typeof makeProviderTurnAnalytics>>,
    ) => Effect.Effect<A, E>,
  ) => {
    const config = Layer.effect(
      ServerConfig.ServerConfig,
      Effect.gen(function* () {
        const base = yield* ServerConfig.ServerConfig;
        return ServerConfig.ServerConfig.of({ ...base, mode: "desktop" });
      }),
    ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), app.baseDir)));
    const analytics = AnalyticsService.layer.pipe(
      Layer.provideMerge(config),
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            AGENT_NATIVE_ANALYTICS_ENDPOINT: "https://analytics.example.test/track",
          }),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HostProcess.Platform, "darwin"),
          Layer.succeed(HostProcess.Architecture, "arm64"),
          Layer.succeed(HostProcess.Environment, app.env),
          Layer.succeed(HttpClient.HttpClient, app.client),
          ManagedPolicy.layerTest(),
        ),
      ),
    );
    const watched = Layer.effect(
      AnalyticsService.AnalyticsService,
      Effect.gen(function* () {
        const real = yield* AnalyticsService.AnalyticsService;
        yield* Effect.addFinalizer(() => Effect.sync(() => app.log?.push("analytics closed")));
        return AnalyticsService.AnalyticsService.of({
          ...real,
          record: (event, properties, options) =>
            Effect.suspend(() => {
              if (event === PRECISION_SHADOW_EVENT) app.log?.push("signal recorded");
              return real.record(event, properties, options);
            }),
        });
      }),
    ).pipe(Layer.provide(analytics));
    // Built as a layer on analytics, as the server builds it, so they close in the server's order.
    const turnAnalyticsLayer = Layer.effect(
      ProviderTurnAnalytics,
      makeProviderTurnAnalytics({
        buildOrigin: "team-dmg",
        precisionModel: { score: () => Effect.succeed({ fired: false, version: "v1" }) },
      }),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          watched,
          config,
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([] as ReadonlyArray<ServerProvider>),
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      return yield* body(yield* ProviderTurnAnalytics);
    }).pipe(
      Effect.provide(
        turnAnalyticsLayer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  };

  const playTurn = Effect.fn("PrecisionShadowReview.test.playTurn")(function* (
    turnAnalytics: Effect.Success<ReturnType<typeof makeProviderTurnAnalytics>>,
    played: Turn,
  ) {
    yield* turnAnalytics.runStarted({ runId: run1, driver: played.driver, context: context(run1) });
    for (const item of played.updates) {
      yield* turnAnalytics.turnItemObserved({
        threadId,
        deliveredRunId: run1,
        item: { id: item.id, type: item.type, runId: run1, threadId },
        shadow: extractShadowItemMetadata(item),
      });
    }
    yield* turnAnalytics.turnCompleted({
      driver: played.driver,
      providerTurn: makeProviderTurn("turn:1"),
      context: context(run1),
    });
    yield* turnAnalytics.runSettled({
      runId: run1,
      status: "completed",
      completedAt: at(2_000),
      childrenRunning: false,
    });
    yield* turnAnalytics.nextHumanTurnStarted(() => ({
      followUpRunId: run2,
      followUpModel: MODEL_SELECTION.model,
      priorModel: MODEL_SELECTION.model,
      threadId,
      priorRunId: run1,
      priorUserMessageId: MessageId.make("msg:1"),
      nextMessageText: nextMessage,
      loadPriorRun: () => Effect.succeed(played.records),
    }));
    yield* turnAnalytics.runStarted({ runId: run2, driver: played.driver, context: context(run2) });
  });

  const tempDir = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-follow-up-" }));
  }).pipe(Effect.provide(NodeServices.layer));

  const savedSignals = (baseDir: string) => {
    const dir = NodePath.join(baseDir, "userdata", "follow-up-signals");
    return NodeFS.existsSync(dir) ? NodeFS.readdirSync(dir) : [];
  };

  // The label wait, then the longest random delay before sending.
  const throughLabels = TestClock.adjust(PrecisionFollowUp.NEXT_STEP_LIMIT_MS);
  const pastLongestDelay = TestClock.adjust("2 hours");

  describe.each(["claudeAgent", "codex"] as const)("%s", (driver) => {
    it.effect("sends one event after the delay for a clean edit and a follow-up", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { sent, client } = receiver();
          yield* runApp({ baseDir: yield* tempDir, client, env: {} }, (turnAnalytics) =>
            Effect.gen(function* () {
              yield* playTurn(turnAnalytics, cleanEdit(driver));
              yield* throughLabels;
              yield* TestClock.adjust("4 minutes");
              expect(sent).toHaveLength(0);
              yield* pastLongestDelay;
            }),
          );
          expect(sent).toHaveLength(1);
          expect(JSON.parse(sent[0]!).properties).toMatchObject({
            outcome: "abstain",
            slice: "file_change",
            activity: "edit",
          });
        }),
      ),
    );

    it.effect("sends the waiting event exactly once after the app quits and starts again", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { sent, client } = receiver();
          const baseDir = yield* tempDir;
          yield* runApp({ baseDir, client, env: {} }, (turnAnalytics) =>
            Effect.gen(function* () {
              yield* playTurn(turnAnalytics, cleanEdit(driver));
              yield* throughLabels;
              yield* TestClock.adjust("1 minute");
            }),
          );
          expect(sent).toHaveLength(0);
          yield* runApp({ baseDir, client, env: {} }, () => pastLongestDelay);
          yield* runApp({ baseDir, client, env: {} }, () => pastLongestDelay);
          expect(sent).toHaveLength(1);
        }),
      ),
    );

    it.effect("saves a signal still waiting for its label at quit and sends it once", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { sent, client } = receiver();
          const baseDir = yield* tempDir;
          const log: Array<string> = [];
          yield* runApp({ baseDir, client, env: {}, log }, (turnAnalytics) =>
            Effect.gen(function* () {
              yield* playTurn(turnAnalytics, cleanEdit(driver));
              yield* TestClock.adjust("1 minute");
              expect(log).toEqual([]);
            }),
          );
          // Finished and saved before analytics closed, not after.
          expect(log).toEqual(["signal recorded", "analytics closed"]);
          expect(savedSignals(baseDir)).toHaveLength(1);
          expect(sent).toHaveLength(0);
          yield* runApp({ baseDir, client, env: {} }, () => pastLongestDelay);
          yield* runApp({ baseDir, client, env: {} }, () => pastLongestDelay);
          expect(sent).toHaveLength(1);
          // Nothing had happened yet, so it carries the label a full wait gives.
          expect(JSON.parse(sent[0]!).properties).toMatchObject({
            outcome: "abstain",
            slice: "file_change",
            nextStep: "other",
          });
        }),
      ),
    );

    it.effect("saves and sends nothing when usage data is off at quit", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { sent, client } = receiver();
          const baseDir = yield* tempDir;
          // Usage data can change while the app runs only after the desktop shell answers.
          const env: NodeJS.ProcessEnv = { T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1" };
          yield* runApp({ baseDir, client, env }, (turnAnalytics) =>
            Effect.gen(function* () {
              delete env.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING;
              yield* playTurn(turnAnalytics, cleanEdit(driver));
              yield* TestClock.adjust("1 minute");
              env.T3CODE_TELEMETRY_ENABLED = "false";
            }),
          );
          expect(savedSignals(baseDir)).toHaveLength(0);
          yield* runApp({ baseDir, client, env: {} }, () => pastLongestDelay);
          expect(sent).toHaveLength(0);
        }),
      ),
    );

    it.effect("sends nothing when usage data is turned off during the delay", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { sent, client } = receiver();
          const env: NodeJS.ProcessEnv = { T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1" };
          yield* runApp({ baseDir: yield* tempDir, client, env }, (turnAnalytics) =>
            Effect.gen(function* () {
              delete env.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING;
              yield* playTurn(turnAnalytics, cleanEdit(driver));
              yield* throughLabels;
              env.T3CODE_TELEMETRY_ENABLED = "false";
              yield* pastLongestDelay;
            }),
          );
          expect(sent).toHaveLength(0);
        }),
      ),
    );
  });
});
