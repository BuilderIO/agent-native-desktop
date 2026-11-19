import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * Opt-in diagnostic that attributes a tool call's wall time to the phase that owned it. Every
 * stamp is a monotonic reading taken when this process observed a boundary, so an unobserved
 * phase is reported as unavailable, never as zero. Records carry opaque ids and enumerations
 * only: no command text, output, path, or token reaches a log.
 */

const TOOL_TIMING_PHASES = [
  "tool_use",
  "callback_entered",
  "user_prompted",
  "callback_returned",
  "task_started",
  "task_ended",
  "result_received",
  "result_handling",
  "settle_emitted",
  "dequeued",
  "committed",
  "streamed",
] as const;
export type ToolTimingPhase = (typeof TOOL_TIMING_PHASES)[number];

const DOWNSTREAM_PHASES: ReadonlySet<ToolTimingPhase> = new Set([
  "dequeued",
  "committed",
  "streamed",
]);

export type ToolTimingMeasure =
  | { readonly status: "measured"; readonly ms: number }
  | {
      readonly status: "unavailable";
      readonly reason: "missing_mark";
      readonly missing: ReadonlyArray<ToolTimingPhase>;
    }
  | { readonly status: "unavailable"; readonly reason: "out_of_order" }
  | { readonly status: "unavailable"; readonly reason: "provider_duration_absent" }
  | { readonly status: "not_applicable" };

export interface ToolTimingFacts {
  readonly threadId?: string;
  readonly turnId?: string;
  readonly kind?: string;
  readonly taskType?: string;
  readonly taskId?: string;
  readonly taskStatus?: string;
  readonly providerTaskDurationMs?: number;
  readonly providerToolElapsedMs?: number;
  readonly heldBehindHandlerMs?: number;
}

export interface ToolCallTiming {
  readonly key: string;
  readonly threadId: string | null;
  readonly turnId: string | null;
  readonly taskId: string | null;
  readonly kind: string;
  readonly taskType: string | null;
  readonly taskBacked: boolean;
  readonly final: boolean;
  /** Host time: this process held the call. */
  readonly host: {
    readonly permissionCallback: ToolTimingMeasure;
    readonly lockWait: ToolTimingMeasure;
    readonly ingest: ToolTimingMeasure;
    readonly queue: ToolTimingMeasure;
    readonly commit: ToolTimingMeasure;
    readonly stream: ToolTimingMeasure;
  };
  readonly user: { readonly permissionWait: ToolTimingMeasure };
  /** Only where the runner exposes task boundaries; the CLI's internal queue is not visible. */
  readonly runner: {
    readonly launch: ToolTimingMeasure;
    readonly execution: ToolTimingMeasure;
    readonly exitToResult: ToolTimingMeasure;
  };
  /** Includes model, CLI, and tool time. Never host time on its own. */
  readonly callToResult: ToolTimingMeasure;
  readonly providerReported: {
    readonly taskDurationMs: number | null;
    readonly toolElapsedMs: number | null;
    readonly taskStatus: string | null;
  };
  /** Observed task span minus the provider's own duration: delay seeing the start or exit. */
  readonly observationSlack: ToolTimingMeasure & { readonly signedMs?: number };
  /** Upper bound on how long the previous SDK message's handler could have held this result. */
  readonly heldBehindHandlerMs: number | null;
}

export interface ConcurrencyAccounting {
  readonly intervals: number;
  readonly unionMs: number;
  readonly sumMs: number;
  readonly overlapMs: number;
  readonly soloMs: number;
  readonly multiMs: number;
  readonly peak: number;
}

export interface ToolTurnTiming {
  readonly turnId: string;
  readonly window: ToolTimingMeasure;
  readonly calls: number;
  readonly openCalls: number;
  readonly runningTasks: number;
  readonly droppedCalls: number;
  readonly toolCalls: ConcurrencyAccounting;
  readonly taskExecution: ConcurrencyAccounting;
  /** Window minus time any tool was in flight: model generation, thinking, and scheduling. */
  readonly unattributedIdle: ToolTimingMeasure;
  readonly provenHostMs: {
    readonly permissionCallback: number;
    readonly lockWait: number;
    readonly ingest: number;
    readonly queue: number;
    readonly commit: number;
    readonly stream: number;
    readonly total: number;
  };
  readonly unavailableHostPhases: Readonly<Record<keyof ToolCallTiming["host"], number>>;
  readonly slowest: ReadonlyArray<{
    readonly key: string;
    readonly kind: string;
    readonly callToResultMs: number;
    readonly exclusiveMs: number;
    readonly overlappedMs: number;
    readonly hostMs: number;
  }>;
}

interface Entry {
  readonly key: string;
  readonly marks: Map<ToolTimingPhase, bigint>;
  facts: ToolTimingFacts;
  reported: boolean;
}

interface Interval {
  readonly key: string;
  readonly startNs: bigint;
  readonly endNs: bigint;
}

const NS_PER_MS = 1_000_000n;
const SLOWEST_LIMIT = 3;
const HOST_PHASE_NAMES = [
  "permissionCallback",
  "lockWait",
  "ingest",
  "queue",
  "commit",
  "stream",
] as const;

const toMs = (ns: bigint) => Number((ns * 1000n) / NS_PER_MS) / 1000;

function between(
  entry: Entry,
  from: ReadonlyArray<ToolTimingPhase>,
  to: ToolTimingPhase,
): ToolTimingMeasure {
  const start = from.map((phase) => entry.marks.get(phase)).find((mark) => mark !== undefined);
  const end = entry.marks.get(to);
  if (start === undefined || end === undefined) {
    return {
      status: "unavailable",
      reason: "missing_mark",
      missing: [
        ...(start === undefined ? from.slice(0, 1) : []),
        ...(end === undefined ? [to] : []),
      ],
    };
  }
  if (end < start) return { status: "unavailable", reason: "out_of_order" };
  return { status: "measured", ms: toMs(end - start) };
}

function describeCall(entry: Entry, final: boolean): ToolCallTiming {
  const { marks, facts } = entry;
  const prompted = marks.has("user_prompted");
  const callbackReturned = marks.has("callback_returned");
  const callbackEnd = prompted ? "user_prompted" : "callback_returned";
  const taskBacked = marks.has("task_started");
  const execution = between(entry, ["task_started"], "task_ended");
  const providerTaskDurationMs = facts.providerTaskDurationMs ?? null;
  const observationSlack: ToolCallTiming["observationSlack"] =
    execution.status !== "measured"
      ? execution
      : providerTaskDurationMs === null
        ? { status: "unavailable", reason: "provider_duration_absent" }
        : {
            status: "measured",
            ms: Math.max(0, execution.ms - providerTaskDurationMs),
            signedMs: Math.round((execution.ms - providerTaskDurationMs) * 1000) / 1000,
          };
  return {
    key: entry.key,
    threadId: facts.threadId ?? null,
    turnId: facts.turnId ?? null,
    taskId: facts.taskId ?? null,
    kind: facts.kind ?? "unknown",
    taskType: facts.taskType ?? null,
    taskBacked,
    final,
    host: {
      permissionCallback: between(entry, ["callback_entered"], callbackEnd),
      lockWait: between(entry, ["result_received"], "result_handling"),
      ingest: between(entry, ["result_handling"], "settle_emitted"),
      queue: between(entry, ["settle_emitted"], "dequeued"),
      commit: between(entry, ["dequeued"], "committed"),
      stream: between(entry, ["committed"], "streamed"),
    },
    user: {
      permissionWait: prompted
        ? between(entry, ["user_prompted"], "callback_returned")
        : callbackReturned
          ? { status: "not_applicable" }
          : between(entry, ["user_prompted"], "callback_returned"),
    },
    runner: {
      launch: between(entry, ["callback_returned", "tool_use"], "task_started"),
      execution,
      exitToResult: between(entry, ["task_ended"], "result_received"),
    },
    callToResult: between(entry, ["tool_use"], "result_received"),
    providerReported: {
      taskDurationMs: providerTaskDurationMs,
      toolElapsedMs: facts.providerToolElapsedMs ?? null,
      taskStatus: facts.taskStatus ?? null,
    },
    observationSlack,
    heldBehindHandlerMs: facts.heldBehindHandlerMs ?? null,
  };
}

function accountConcurrency(intervals: ReadonlyArray<Interval>): {
  readonly accounting: ConcurrencyAccounting;
  readonly perKey: ReadonlyMap<string, { readonly exclusiveNs: bigint; readonly sharedNs: bigint }>;
} {
  const points = [
    ...new Set(intervals.flatMap((interval) => [interval.startNs, interval.endNs])),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const perKey = new Map<string, { exclusiveNs: bigint; sharedNs: bigint }>(
    intervals.map((interval) => [interval.key, { exclusiveNs: 0n, sharedNs: 0n }]),
  );
  let unionNs = 0n;
  let soloNs = 0n;
  let multiNs = 0n;
  let peak = 0;
  for (let index = 0; index + 1 < points.length; index += 1) {
    const from = points[index]!;
    const to = points[index + 1]!;
    const active = intervals.filter((interval) => interval.startNs <= from && interval.endNs >= to);
    peak = Math.max(peak, active.length);
    if (active.length === 0) continue;
    const length = to - from;
    unionNs += length;
    if (active.length === 1) soloNs += length;
    else multiNs += length;
    for (const interval of active) {
      const slot = perKey.get(interval.key)!;
      if (active.length === 1) slot.exclusiveNs += length;
      else slot.sharedNs += length;
    }
  }
  const sumNs = intervals.reduce(
    (total, interval) => total + (interval.endNs - interval.startNs),
    0n,
  );
  return {
    accounting: {
      intervals: intervals.length,
      unionMs: toMs(unionNs),
      sumMs: toMs(sumNs),
      overlapMs: toMs(sumNs - unionNs),
      soloMs: toMs(soloNs),
      multiMs: toMs(multiNs),
      peak,
    },
    perKey,
  };
}

export interface ToolTimingLedgerOptions {
  readonly capacity: number;
}

export interface ToolTimingLedger {
  /** A null phase only adds facts to a call already being tracked. */
  readonly mark: (
    key: string,
    phase: ToolTimingPhase | null,
    atNs: bigint,
    facts?: ToolTimingFacts,
  ) => ToolCallTiming | undefined;
  readonly beginTurn: (turnId: string, atNs: bigint) => void;
  readonly reportTurn: (
    turnId: string,
    atNs: bigint,
  ) => { readonly calls: ReadonlyArray<ToolCallTiming>; readonly turn: ToolTurnTiming } | undefined;
}

const settled = (entry: Entry) =>
  entry.marks.has("result_received") &&
  (!entry.marks.has("task_started") || entry.marks.has("task_ended"));

/** Once a turn report has gone out, only the outcome the report was waiting for completes the call. */
const isComplete = (entry: Entry) =>
  settled(entry) &&
  (entry.reported || (entry.marks.has("committed") && entry.marks.has("streamed")));

export function makeToolTimingLedger(options: ToolTimingLedgerOptions): ToolTimingLedger {
  const entries = new Map<string, Entry>();
  const turnStarts = new Map<string, bigint>();
  let dropped = 0;

  const evictOldest = () => {
    while (entries.size > options.capacity) {
      const oldest = entries.keys().next();
      if (oldest.done) return;
      entries.delete(oldest.value);
      dropped += 1;
    }
  };

  return {
    mark: (key, phase, atNs, facts) => {
      let entry = entries.get(key);
      if (entry === undefined) {
        if (phase === null || DOWNSTREAM_PHASES.has(phase)) return undefined;
        entry = { key, marks: new Map(), facts: {}, reported: false };
        entries.set(key, entry);
        evictOldest();
      }
      if (phase !== null && !entry.marks.has(phase)) entry.marks.set(phase, atNs);
      if (facts !== undefined) {
        // First writer wins per field so a later message cannot rewrite an earlier fact.
        const merged: Record<string, unknown> = { ...facts };
        for (const [field, value] of Object.entries(entry.facts)) merged[field] = value;
        // Progress reports a running total, so the latest value is the one that matters.
        const elapsed = Math.max(
          facts.providerToolElapsedMs ?? 0,
          entry.facts.providerToolElapsedMs ?? 0,
        );
        if (elapsed > 0) merged.providerToolElapsedMs = elapsed;
        entry.facts = merged as ToolTimingFacts;
      }
      if (!isComplete(entry)) return undefined;
      entries.delete(key);
      return describeCall(entry, true);
    },
    beginTurn: (turnId, atNs) => {
      turnStarts.set(turnId, atNs);
      while (turnStarts.size > options.capacity) {
        const oldest = turnStarts.keys().next();
        if (oldest.done) break;
        turnStarts.delete(oldest.value);
      }
    },
    reportTurn: (turnId, atNs) => {
      const turnEntries = [...entries.values()].filter((entry) => entry.facts.turnId === turnId);
      const startNs = turnStarts.get(turnId);
      turnStarts.delete(turnId);
      if (turnEntries.length === 0 && startNs === undefined) return undefined;
      const calls = turnEntries.map((entry) => describeCall(entry, settled(entry)));
      for (const entry of turnEntries) {
        if (settled(entry)) entries.delete(entry.key);
        else entry.reported = true;
      }

      const spans: Array<Interval> = [];
      const tasks: Array<Interval> = [];
      let openCalls = 0;
      let runningTasks = 0;
      for (const entry of turnEntries) {
        const start = entry.marks.get("tool_use");
        const end = entry.marks.get("result_received");
        if (start !== undefined && end !== undefined && end >= start) {
          spans.push({ key: entry.key, startNs: start, endNs: end });
        } else if (end === undefined) openCalls += 1;
        const taskStart = entry.marks.get("task_started");
        const taskEnd = entry.marks.get("task_ended");
        if (taskStart !== undefined && taskEnd !== undefined && taskEnd >= taskStart) {
          tasks.push({ key: entry.key, startNs: taskStart, endNs: taskEnd });
        } else if (taskStart !== undefined && taskEnd === undefined) runningTasks += 1;
      }
      const toolAccounting = accountConcurrency(spans);
      const taskAccounting = accountConcurrency(tasks);

      const proven = {
        permissionCallback: 0,
        lockWait: 0,
        ingest: 0,
        queue: 0,
        commit: 0,
        stream: 0,
      };
      const unavailableHostPhases = {
        permissionCallback: 0,
        lockWait: 0,
        ingest: 0,
        queue: 0,
        commit: 0,
        stream: 0,
      };
      const hostMsByKey = new Map<string, number>();
      for (const call of calls) {
        let hostMs = 0;
        for (const name of HOST_PHASE_NAMES) {
          const measure = call.host[name];
          if (measure.status === "measured") {
            proven[name] += measure.ms;
            hostMs += measure.ms;
          } else unavailableHostPhases[name] += 1;
        }
        hostMsByKey.set(call.key, hostMs);
      }
      const round = (value: number) => Math.round(value * 1000) / 1000;
      const provenHostMs = {
        permissionCallback: round(proven.permissionCallback),
        lockWait: round(proven.lockWait),
        ingest: round(proven.ingest),
        queue: round(proven.queue),
        commit: round(proven.commit),
        stream: round(proven.stream),
        total: round(Object.values(proven).reduce((total, value) => total + value, 0)),
      };

      const window: ToolTimingMeasure =
        startNs === undefined
          ? { status: "unavailable", reason: "missing_mark", missing: ["tool_use"] }
          : atNs < startNs
            ? { status: "unavailable", reason: "out_of_order" }
            : { status: "measured", ms: toMs(atNs - startNs) };
      const unattributedIdle: ToolTimingMeasure =
        window.status !== "measured"
          ? window
          : spans.length === 0 && openCalls > 0
            ? { status: "unavailable", reason: "missing_mark", missing: ["result_received"] }
            : {
                status: "measured",
                ms: round(Math.max(0, window.ms - toolAccounting.accounting.unionMs)),
              };

      const slowest = spans
        .map((span) => {
          const slot = toolAccounting.perKey.get(span.key)!;
          return {
            key: span.key,
            kind: turnEntries.find((entry) => entry.key === span.key)?.facts.kind ?? "unknown",
            callToResultMs: toMs(span.endNs - span.startNs),
            exclusiveMs: toMs(slot.exclusiveNs),
            overlappedMs: toMs(slot.sharedNs),
            hostMs: round(hostMsByKey.get(span.key) ?? 0),
          };
        })
        .sort((a, b) => b.callToResultMs - a.callToResultMs)
        .slice(0, SLOWEST_LIMIT);

      return {
        calls,
        turn: {
          turnId,
          window,
          calls: turnEntries.length,
          openCalls,
          runningTasks,
          droppedCalls: dropped,
          toolCalls: toolAccounting.accounting,
          taskExecution: taskAccounting.accounting,
          unattributedIdle,
          provenHostMs,
          unavailableHostPhases,
          slowest,
        },
      };
    },
  };
}

export interface ToolDeliveryTimingShape {
  readonly enabled: boolean;
  readonly now: Effect.Effect<bigint>;
  readonly mark: (
    key: string,
    phase: ToolTimingPhase | null,
    options?: { readonly facts?: ToolTimingFacts; readonly atNs?: bigint },
  ) => Effect.Effect<void>;
  readonly beginTurn: (turnId: string) => Effect.Effect<void>;
  readonly reportTurn: (turnId: string) => Effect.Effect<void>;
}

const DISABLED: ToolDeliveryTimingShape = {
  enabled: false,
  now: Effect.succeed(0n),
  mark: () => Effect.void,
  beginTurn: () => Effect.void,
  reportTurn: () => Effect.void,
};

/** Defaults to disabled, so a stamp site costs one context lookup unless diagnostics are on. */
export class ToolDeliveryTiming extends Context.Reference<ToolDeliveryTimingShape>(
  "t3/orchestration-v2/ToolDeliveryTiming",
  { defaultValue: () => DISABLED },
) {}

const logCall = (record: ToolCallTiming) =>
  Effect.logInfo("tool_timing.call", record).pipe(Effect.annotateLogs({ scope: "tool-timing" }));

const make = (options?: { readonly capacity?: number }): ToolDeliveryTimingShape => {
  const ledger = makeToolTimingLedger({ capacity: options?.capacity ?? 256 });
  const now = Clock.monotonicTimeNanos;
  return {
    enabled: true,
    now,
    // Per-message stamp: a span here would cost more than the interval it measures.
    mark: Effect.fnUntraced(function* (key, phase, markOptions) {
      const atNs = markOptions?.atNs ?? (yield* now);
      const finished = ledger.mark(key, phase, atNs, markOptions?.facts);
      if (finished !== undefined) yield* logCall(finished);
    }),
    beginTurn: (turnId) =>
      Effect.flatMap(now, (atNs) => Effect.sync(() => ledger.beginTurn(turnId, atNs))),
    reportTurn: Effect.fn("ToolDeliveryTiming.reportTurn")(function* (turnId) {
      const report = ledger.reportTurn(turnId, yield* now);
      if (report === undefined) return;
      for (const call of report.calls) yield* logCall(call);
      yield* Effect.logInfo("tool_timing.turn", report.turn).pipe(
        Effect.annotateLogs({ scope: "tool-timing" }),
      );
    }),
  };
};

export const layerEnabled = Layer.sync(ToolDeliveryTiming, () => make());

/** Diagnostics stay off unless the operator sets T3CODE_TOOL_TIMING. */
export const layerFromConfig = Layer.unwrap(
  Config.Boolean("T3CODE_TOOL_TIMING").pipe(
    Config.withDefault(false),
    Effect.map((enabled) => (enabled ? layerEnabled : Layer.empty)),
  ),
);
