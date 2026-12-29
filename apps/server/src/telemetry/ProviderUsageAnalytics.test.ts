import {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import { type ServerProvider } from "@t3tools/contracts/server";
import { type TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import { projectEvent } from "./eventProjection.ts";
import { modelLabel } from "./ProviderDimensions.ts";
import {
  ProviderTurnAnalytics,
  RequestUsageLedger,
  layer,
  providerTurnProperties,
  replyFailureReason,
  type ProviderTurnAnalyticsContext,
  type ProviderTurnSegment,
} from "./ProviderUsageAnalytics.ts";

const makeServerProvider = (driver: string, models: ReadonlyArray<string>): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-06-01T12:00:00.000Z",
  models: models.map((slug) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities: null,
  })),
  slashCommands: [],
  skills: [],
});

const providers: ReadonlyArray<ServerProvider> = [
  makeServerProvider("codex", ["gpt-6-sol"]),
  makeServerProvider("claudeAgent", ["claude-opus-5-5"]),
];
const label = (driver: string, model: string) => modelLabel(providers, driver, model);

const at = (ms: number) => DateTime.makeUnsafe(ms);
const complete = (
  input: number,
  output: number,
  extra: Partial<Extract<TurnTokenUsage, { readonly usageStatus: "complete" }>> = {},
): TurnTokenUsage => ({
  usageStatus: "complete",
  usageScope: "main_agent",
  hasSubagents: false,
  inputTokens: input,
  outputTokens: output,
  ...extra,
});

const turn = (id: string, usage: TurnTokenUsage): OrchestrationV2ProviderTurn => ({
  id: ProviderTurnId.make(id),
  providerThreadId: ProviderThreadId.make("provider-thread"),
  nodeId: NodeId.make(`node:${id}`),
  runAttemptId: null,
  nativeTurnRef: null,
  ordinal: 1,
  status: "completed",
  startedAt: at(1_000),
  completedAt: at(4_000),
  turnTokenUsage: usage,
});

const context = (runId: string, segment: ProviderTurnSegment): ProviderTurnAnalyticsContext => ({
  runId: RunId.make(runId),
  modelSelection: {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-6-sol",
    options: [
      { id: "reasoningEffort", value: "xhigh" },
      { id: "serviceTier", value: "priority" },
    ],
  },
  runtimeMode: "full-access",
  interactionMode: "default",
  origin: { createdBy: "user", creationSource: "web", scheduled: false, subagent: false },
  segment,
});

const settled = (runId: string) => ({
  runId: RunId.make(runId),
  status: "completed" as const,
  completedAt: at(9_000),
  childrenRunning: false,
});

describe("provider usage reporting", () => {
  it.effect(
    "records one request across a continuation, a child, a replay, and a late child",
    () => {
      const recorded: Array<readonly [string, Readonly<Record<string, unknown>> | undefined]> = [];
      const layerTest = layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              AnalyticsService.AnalyticsService,
              makeTestAnalytics((event, properties) =>
                Effect.sync(() => {
                  recorded.push([event, properties]);
                  return true;
                }),
              ),
            ),
            Layer.effect(
              ProviderRegistry.ProviderRegistry,
              Effect.map(ProviderRegistry.ProviderRegistry, (base) =>
                ProviderRegistry.ProviderRegistry.of({
                  ...base,
                  getProviders: Effect.succeed(providers),
                }),
              ),
            ).pipe(Layer.provide(ProviderRegistry.layerEmpty)),
            ServerConfig.layerTest(process.cwd(), {
              prefix: "t3-provider-usage-analytics-",
            }).pipe(Layer.provide(NodeServices.layer)),
          ),
        ),
      );
      return Effect.gen(function* () {
        const analytics = yield* ProviderTurnAnalytics;
        const root = context("run-a", "initial");
        yield* analytics.runStarted({ runId: RunId.make("run-a"), driver: "codex", context: root });
        const first = { driver: "codex", context: root };
        const firstTurn = turn("root", complete(100, 10, { models: ["gpt-6-sol"] }));
        yield* analytics.turnCompleted({ ...first, providerTurn: firstTurn });
        yield* analytics.turnCompleted({ ...first, providerTurn: firstTurn });
        yield* analytics.turnCompleted({
          driver: "codex",
          context: context("run-a", "continuation"),
          providerTurn: turn("goal", complete(50, 5, { models: ["gpt-6-sol"] })),
        });
        yield* analytics.turnCompleted({
          driver: "codex",
          context: context("run-a", "native_child"),
          providerTurn: turn("child", complete(20, 2)),
        });
        yield* analytics.runSettled(settled("run-a"));
        yield* analytics.turnCompleted({
          driver: "codex",
          context: context("run-a", "native_child"),
          providerTurn: turn("late-child", complete(7, 1)),
        });
        yield* analytics.runSettled(settled("run-a"));
        yield* analytics.runStarted({
          runId: RunId.make("run-b"),
          driver: "codex",
          context: context("run-b", "initial"),
        });
        yield* analytics.runSettled(settled("run-b"));

        const requests = recorded.filter(([event]) => event === "provider.request.completed");
        expect(recorded.filter(([event]) => event === "provider.turn.completed")).toHaveLength(5);
        expect(requests).toHaveLength(2);
        const sentAt = (tier: "minimal" | "full") =>
          projectEvent(tier, "provider.request.completed", requests[0]?.[1])?.properties;
        // Raw model names leave at Full only.
        expect(sentAt("full")).toMatchObject({ rawModel: "gpt-6-sol" });
        // The whole Minimal payload: no run, turn, or thread ids, prompts, or raw model names.
        expect(sentAt("minimal")).toEqual({
          reportVersion: 2,
          provider: "codex",
          requestKind: "user",
          terminalStatus: "completed",
          lifecycleObserved: true,
          model: "gpt-6-sol",
          effort: "xhigh",
          serviceTier: "fast",
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "user",
          creationSource: "web",
          scheduled: false,
          subagent: false,
          providerTurns: 2,
          continuations: 1,
          steeringRestarts: 0,
          usageStatus: "complete",
          inputTokens: 150,
          outputTokens: 15,
          nativeChildTurns: 1,
          childUsageStatus: "complete",
          childInputTokens: 20,
          childOutputTokens: 2,
          // Codex does not yet surface every tool call as a turn item, so zero is not provable.
          toolActivity: "unknown",
          durationMs: 8_000,
        });
        expect(requests[1]?.[1]).toMatchObject({ providerTurns: 0, usageStatus: "unavailable" });
      }).pipe(Effect.provide(layerTest));
    },
  );

  it("reports catalog models by slug, custom models by driver, and closed efforts only", () => {
    const routed = (model: string, variant: string) =>
      providerTurnProperties(
        {
          driver: "opencode",
          context: {
            modelSelection: {
              instanceId: ProviderInstanceId.make("opencode"),
              model,
              options: [{ id: "variant", value: variant }],
            },
          },
          providerTurn: turn("t", complete(1, 1, { models: [model] })),
        },
        label,
      );
    expect(routed("my-proxy/claude-opus-5-5", "high")).toMatchObject({
      model: "claude-opus-5-5",
      observedModel: "claude-opus-5-5",
      effort: "high",
    });
    const local = routed("ollama/acme-internal", "secret-variant");
    expect(local).toMatchObject({
      model: "custom:opencode",
      observedModel: "custom:opencode",
    });
    expect(local).not.toHaveProperty("effort");
  });
});

describe("request tool activity", () => {
  const THREAD = ThreadId.make("thread-a");
  const item = (
    id: string,
    type: string,
    runId: string | null = "run-a",
    threadId: ThreadId = THREAD,
  ) => ({ id, type, runId: runId === null ? null : RunId.make(runId), threadId });
  const observe = (
    ledger: RequestUsageLedger,
    turnItem: ReturnType<typeof item>,
    deliveredRunId = "run-a",
  ) =>
    ledger.observeItem({
      threadId: THREAD,
      deliveredRunId: RunId.make(deliveredRunId),
      item: turnItem,
    });
  const begin = (
    ledger: RequestUsageLedger,
    runId = "run-a",
    options: { driver?: string; restart?: boolean } = {},
  ) => {
    const driver = options.driver ?? "claudeAgent";
    ledger.start(RunId.make(runId), driver, {
      ...context(runId, "initial"),
      threadId: THREAD,
      ...(options.restart === true ? { restartContinuation: true } : {}),
    });
    ledger.add({
      driver,
      context: { ...context(runId, "initial"), threadId: THREAD },
      providerTurn: turn(`${runId}-root`, complete(10, 1)),
    });
  };
  const finish = (
    ledger: RequestUsageLedger,
    runId = "run-a",
    report: { status?: OrchestrationV2ProviderTurn["status"]; childrenRunning?: boolean } = {},
  ) => ledger.settle({ ...settled(runId), ...report }, label);

  it.each([
    ["api_error_401", "token_expired", "auth_expired"],
    ["api_error_429", "busy", "rate_limit"],
    ["process_exited_nonzero", "failed", "process_exit"],
    [null, "ETIMEDOUT", "timeout"],
    [null, "ECONNRESET", "network"],
    ["untrusted name", "other", "unknown"],
  ] as const)("reports a closed reason for %s / %s", (code, detail, expected) => {
    const ledger = new RequestUsageLedger();
    begin(ledger);
    const failureReason = replyFailureReason({
      class: "provider_error",
      code,
      retryable: null,
      message: detail + " private@example.org",
    });
    const request = ledger.settle({ ...settled("run-a"), status: "failed", failureReason }, label);
    const sent = projectEvent("minimal", "provider.request.completed", request)?.properties;
    expect(sent?.failureReason).toBe(expected);
    expect(JSON.stringify(request)).not.toContain("private@example.org");
  });

  it("reports none only for a fully observed completed run on a covered provider", () => {
    const ledger = new RequestUsageLedger();
    begin(ledger);
    observe(ledger, item("answer", "assistant_message"));
    observe(ledger, item("thought", "reasoning"));
    const request = finish(ledger);
    expect(request).toMatchObject({ toolActivity: "none" });
    expect(request).not.toHaveProperty("toolItems");
  });

  it("reports none for a completed run that produced no items at all", () => {
    const ledger = new RequestUsageLedger();
    begin(ledger);
    expect(finish(ledger)).toMatchObject({ toolActivity: "none" });
  });

  it("reports observed with a coarse count, counting a replayed item once", () => {
    const ledger = new RequestUsageLedger();
    begin(ledger);
    observe(ledger, item("read", "dynamic_tool"));
    observe(ledger, item("read", "dynamic_tool"));
    expect(finish(ledger)).toMatchObject({ toolActivity: "observed", toolItems: "one" });

    for (const [runId, count, bucket] of [
      ["few", 3, "few"],
      ["many", 9, "many"],
    ] as const) {
      begin(ledger, runId);
      for (let index = 0; index < count; index++) {
        observe(ledger, item(`${runId}-${index}`, "command_execution", runId), runId);
      }
      expect(finish(ledger, runId)).toMatchObject({ toolActivity: "observed", toolItems: bucket });
    }
  });

  it("treats every tool-type item and a pending approval as activity", () => {
    for (const type of [
      "dynamic_tool",
      "command_execution",
      "file_change",
      "file_search",
      "web_search",
      "subagent",
      "approval_request",
    ]) {
      const ledger = new RequestUsageLedger();
      begin(ledger);
      observe(ledger, item("tool", type));
      expect(finish(ledger), type).toMatchObject({ toolActivity: "observed" });
    }
  });

  it("never reports none after a tool item, whatever the status or provider", () => {
    for (const driver of ["claudeAgent", "codex", "grok"]) {
      const ledger = new RequestUsageLedger();
      begin(ledger, "run-a", { driver });
      observe(ledger, item("edit", "file_change"));
      expect(finish(ledger, "run-a", { status: "interrupted" })).toMatchObject({
        toolActivity: "observed",
      });
    }
  });

  it("keeps a restart continuation unknown, though it still reports tools it saw", () => {
    const quiet = new RequestUsageLedger();
    begin(quiet, "run-a", { restart: true });
    expect(finish(quiet)).toMatchObject({ lifecycleObserved: false, toolActivity: "unknown" });

    const busy = new RequestUsageLedger();
    begin(busy, "run-a", { restart: true });
    observe(busy, item("run", "command_execution"));
    expect(finish(busy)).toMatchObject({ toolActivity: "observed" });
  });

  it("keeps a provider without verified tool-item coverage unknown", () => {
    for (const driver of ["codex", "cursor", "opencode", "unlisted"]) {
      const ledger = new RequestUsageLedger();
      begin(ledger, "run-a", { driver });
      expect(finish(ledger), driver).toMatchObject({ toolActivity: "unknown" });
    }
  });

  it("keeps unsettled, interrupted, failed, and cancelled runs unknown", () => {
    for (const status of ["interrupted", "failed", "cancelled"] as const) {
      const ledger = new RequestUsageLedger();
      begin(ledger);
      expect(finish(ledger, "run-a", { status }), status).toMatchObject({
        toolActivity: "unknown",
      });
    }
    const running = new RequestUsageLedger();
    begin(running);
    expect(finish(running, "run-a", { childrenRunning: true })).toMatchObject({
      toolActivity: "unknown",
    });
  });

  it("keeps a run unknown when no provider turn was seen or a child or local command ran", () => {
    const empty = new RequestUsageLedger();
    empty.start(RunId.make("run-a"), "claudeAgent", { ...context("run-a", "initial") });
    expect(finish(empty)).toMatchObject({ toolActivity: "unknown" });

    const child = new RequestUsageLedger();
    begin(child);
    child.add({
      driver: "claudeAgent",
      context: { ...context("run-a", "native_child"), threadId: THREAD },
      providerTurn: turn("run-a-child", complete(1, 1)),
    });
    expect(finish(child)).toMatchObject({ toolActivity: "unknown" });

    const delegated = new RequestUsageLedger();
    delegated.start(RunId.make("run-a"), "claudeAgent", context("run-a", "initial"));
    delegated.add({
      driver: "claudeAgent",
      context: context("run-a", "initial"),
      providerTurn: turn("run-a-root", complete(1, 1, { hasSubagents: true })),
    });
    expect(finish(delegated)).toMatchObject({ toolActivity: "unknown" });

    const local = new RequestUsageLedger();
    local.start(RunId.make("run-a"), "claudeAgent", context("run-a", "initial"));
    local.add({
      driver: "claudeAgent",
      context: context("run-a", "initial"),
      providerTurn: turn("run-a-root", complete(0, 0, { localCommand: true })),
    });
    expect(finish(local)).toMatchObject({ toolActivity: "unknown" });
  });

  it("keeps items of an ambiguous, unrecognized, or unbound kind from becoming zero", () => {
    for (const type of [
      "user_input_request",
      "proposed_plan",
      "todo_list",
      "notification",
      "thread_created",
      "handoff_request",
      "feedback_request",
      "secret_request",
      "link_request",
      "a_future_item_type",
    ]) {
      const ledger = new RequestUsageLedger();
      begin(ledger);
      observe(ledger, item("odd", type));
      expect(finish(ledger), type).toMatchObject({ toolActivity: "unknown" });
    }

    const unbound = new RequestUsageLedger();
    begin(unbound);
    observe(unbound, item("floating", "assistant_message", null));
    expect(finish(unbound)).toMatchObject({ toolActivity: "unknown" });
  });

  it("binds an item only to its own run, so an inherited item never reaches another run", () => {
    const ledger = new RequestUsageLedger();
    begin(ledger, "run-a");
    // An earlier run's background tool item arrives on this run's stream.
    observe(ledger, item("inherited", "command_execution", "run-earlier"), "run-a");
    expect(finish(ledger, "run-a")).toMatchObject({ toolActivity: "none" });
  });

  it("keeps interleaved runs apart", () => {
    const ledger = new RequestUsageLedger();
    begin(ledger, "run-a");
    begin(ledger, "run-b");
    observe(ledger, item("a-edit", "file_change", "run-a"), "run-b");
    observe(ledger, item("b-note", "assistant_message", "run-b"), "run-b");
    expect(finish(ledger, "run-a")).toMatchObject({ toolActivity: "observed", toolItems: "one" });
    expect(finish(ledger, "run-b")).toMatchObject({ toolActivity: "none" });
  });

  it("ignores another thread's item and a mismatched thread for the run", () => {
    const ledger = new RequestUsageLedger();
    begin(ledger);
    // A native child's thread carries its own items; the parent shows a subagent item instead.
    observe(
      ledger,
      item("child-tool", "command_execution", "run-a", ThreadId.make("thread-child")),
    );
    expect(finish(ledger)).toMatchObject({ toolActivity: "none" });

    const mismatch = new RequestUsageLedger();
    begin(mismatch);
    mismatch.observeItem({
      threadId: ThreadId.make("thread-b"),
      deliveredRunId: RunId.make("run-a"),
      item: item("other-tab", "command_execution", "run-a", ThreadId.make("thread-b")),
    });
    expect(finish(mismatch)).toMatchObject({ toolActivity: "unknown" });
  });

  it("leaves a request with an item but no started run unknown and unreported", () => {
    const ledger = new RequestUsageLedger();
    observe(ledger, item("early", "assistant_message"));
    expect(finish(ledger)).toBeUndefined();
    const late = new RequestUsageLedger();
    observe(late, item("early", "assistant_message"));
    begin(late);
    expect(finish(late)).toMatchObject({ lifecycleObserved: false, toolActivity: "unknown" });
  });

  it("ignores an item after the run settled and keeps its report once", () => {
    const ledger = new RequestUsageLedger();
    begin(ledger);
    expect(finish(ledger)).toMatchObject({ toolActivity: "none" });
    observe(ledger, item("late", "command_execution"));
    expect(finish(ledger)).toBeUndefined();
  });

  it("counts an item seen before a steering restart", () => {
    const ledger = new RequestUsageLedger();
    begin(ledger);
    observe(ledger, item("before", "web_search"));
    ledger.add({
      driver: "claudeAgent",
      context: { ...context("run-a", "steering_restart"), threadId: THREAD },
      providerTurn: turn("run-a-steered", complete(5, 1)),
    });
    expect(finish(ledger)).toMatchObject({ toolActivity: "observed", steeringRestarts: 1 });
  });

  it("sends only closed values: no ids, names, or paths ride with the activity", () => {
    const ledger = new RequestUsageLedger();
    begin(ledger);
    observe(ledger, item("secret-item-id", "dynamic_tool"));
    const request = finish(ledger);
    expect(request).toMatchObject({ toolActivity: "observed", toolItems: "one" });
    expect(JSON.stringify(request)).not.toMatch(/secret-item-id|thread-a|run-a/);
  });
});
