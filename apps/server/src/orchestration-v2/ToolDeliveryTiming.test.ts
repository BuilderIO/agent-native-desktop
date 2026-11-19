import { assert, describe, it } from "@effect/vitest";

import {
  makeToolTimingLedger,
  type ToolTimingFacts,
  type ToolTimingPhase,
} from "./ToolDeliveryTiming.ts";

const ms = (value: number) => BigInt(Math.round(value * 1_000_000));
const TURN = "turn-1";

function schedule(
  ledger: ReturnType<typeof makeToolTimingLedger>,
  key: string,
  marks: ReadonlyArray<readonly [ToolTimingPhase, number]>,
  facts: ToolTimingFacts = {},
) {
  for (const [phase, atMs] of marks) {
    ledger.mark(key, phase, ms(atMs), { turnId: TURN, kind: "command_execution", ...facts });
  }
}

const measured = (value: { readonly status: string; readonly ms?: number }) => {
  assert.equal(value.status, "measured");
  return value.ms;
};

describe("ToolTimingLedger", () => {
  it("reconciles overlapping calls against serial time", () => {
    const ledger = makeToolTimingLedger({ capacity: 16 });
    ledger.beginTurn(TURN, ms(0));
    schedule(ledger, "a", [
      ["tool_use", 0],
      ["result_received", 10_000],
    ]);
    schedule(ledger, "b", [
      ["tool_use", 2_000],
      ["result_received", 8_000],
    ]);
    schedule(ledger, "c", [
      ["tool_use", 12_000],
      ["result_received", 15_000],
    ]);

    const report = ledger.reportTurn(TURN, ms(20_000));
    assert.isDefined(report);
    const { toolCalls, unattributedIdle, window, slowest } = report!.turn;
    assert.deepStrictEqual(toolCalls, {
      intervals: 3,
      unionMs: 13_000,
      sumMs: 19_000,
      overlapMs: 6_000,
      soloMs: 7_000,
      multiMs: 6_000,
      peak: 2,
    });
    assert.equal(measured(window), 20_000);
    assert.equal(measured(unattributedIdle), 7_000);
    const a = slowest.find((call) => call.key === "a");
    const b = slowest.find((call) => call.key === "b");
    assert.deepStrictEqual(
      [a?.callToResultMs, a?.exclusiveMs, a?.overlappedMs],
      [10_000, 4_000, 6_000],
    );
    assert.deepStrictEqual([b?.callToResultMs, b?.exclusiveMs, b?.overlappedMs], [6_000, 0, 6_000]);
  });

  it("treats a call without a result as open, never as a zero-length span", () => {
    const ledger = makeToolTimingLedger({ capacity: 16 });
    ledger.beginTurn(TURN, ms(0));
    schedule(ledger, "done", [
      ["tool_use", 0],
      ["result_received", 1_000],
    ]);
    schedule(ledger, "pending", [["tool_use", 500]]);

    const report = ledger.reportTurn(TURN, ms(5_000))!;
    assert.equal(report.turn.openCalls, 1);
    assert.equal(report.turn.toolCalls.intervals, 1);
    assert.equal(report.turn.toolCalls.sumMs, 1_000);
    const pending = report.calls.find((call) => call.key === "pending")!;
    assert.equal(pending.final, false);
    assert.deepStrictEqual(pending.callToResult, {
      status: "unavailable",
      reason: "missing_mark",
      missing: ["result_received"],
    });
  });

  it("marks runner phases unavailable for a tool the runner never exposes", () => {
    const ledger = makeToolTimingLedger({ capacity: 16 });
    ledger.beginTurn(TURN, ms(0));
    schedule(ledger, "read", [
      ["tool_use", 0],
      ["result_received", 51_289],
    ]);

    const [call] = ledger.reportTurn(TURN, ms(60_000))!.calls;
    assert.equal(call?.taskBacked, false);
    assert.equal(measured(call!.callToResult), 51_289);
    assert.equal(call?.runner.execution.status, "unavailable");
    assert.equal(call?.runner.launch.status, "unavailable");
    assert.equal(call?.runner.exitToResult.status, "unavailable");
    assert.equal(call?.observationSlack.status, "unavailable");
    assert.equal(call?.host.stream.status, "unavailable");
  });

  it("separates slow execution from slow observation of a task's exit", () => {
    const ledger = makeToolTimingLedger({ capacity: 16 });
    ledger.beginTurn(TURN, ms(0));
    // Provider says 30 s and the host saw 30 s: the task itself was slow.
    schedule(
      ledger,
      "slow-task",
      [
        ["tool_use", 0],
        ["task_started", 100],
        ["task_ended", 30_100],
        ["result_received", 30_150],
      ],
      { taskType: "local_bash", providerTaskDurationMs: 30_000 },
    );
    // Provider says 30 s but the host saw 45 s: 15 s passed before the host saw start or exit.
    schedule(
      ledger,
      "late-delivery",
      [
        ["tool_use", 0],
        ["task_started", 5_000],
        ["task_ended", 50_000],
        ["result_received", 50_010],
      ],
      { taskType: "local_bash", providerTaskDurationMs: 30_000 },
    );
    // No provider duration: slack cannot be computed and must say so.
    schedule(
      ledger,
      "no-provider-duration",
      [
        ["tool_use", 0],
        ["task_started", 10],
        ["task_ended", 900],
        ["result_received", 905],
      ],
      { taskType: "local_bash" },
    );

    const calls = new Map(ledger.reportTurn(TURN, ms(60_000))!.calls.map((c) => [c.key, c]));
    assert.equal(measured(calls.get("slow-task")!.runner.execution), 30_000);
    assert.equal(measured(calls.get("slow-task")!.observationSlack), 0);
    assert.equal(measured(calls.get("late-delivery")!.runner.execution), 45_000);
    assert.equal(measured(calls.get("late-delivery")!.observationSlack), 15_000);
    assert.deepStrictEqual(calls.get("no-provider-duration")!.observationSlack, {
      status: "unavailable",
      reason: "provider_duration_absent",
    });
  });

  it("counts independent background tasks that overlap after their launch results return", () => {
    const ledger = makeToolTimingLedger({ capacity: 16 });
    ledger.beginTurn(TURN, ms(0));
    for (const [key, started, ended] of [
      ["t1", 100, 40_000],
      ["t2", 200, 30_000],
      ["t3", 300, 90_000],
    ] as const) {
      schedule(ledger, key, [
        ["tool_use", started - 50],
        ["task_started", started],
        ["result_received", started + 10],
        ...(ended > 60_000 ? [] : ([["task_ended", ended]] as const)),
      ]);
    }
    const report = ledger.reportTurn(TURN, ms(60_000))!;
    assert.equal(report.turn.runningTasks, 1);
    assert.deepStrictEqual(report.turn.taskExecution, {
      intervals: 2,
      unionMs: 39_900,
      sumMs: 69_700,
      overlapMs: 29_800,
      soloMs: 10_100,
      multiMs: 29_800,
      peak: 2,
    });
    // Three 60 ms launch calls; the tasks' runtime is not call time.
    assert.equal(report.turn.toolCalls.unionMs, 180);
  });

  it("attributes only observed host phases and counts the ones it never saw", () => {
    const ledger = makeToolTimingLedger({ capacity: 16 });
    ledger.beginTurn(TURN, ms(0));
    schedule(ledger, "mcp", [
      ["tool_use", 0],
      ["callback_entered", 5],
      ["callback_returned", 9],
      ["result_received", 46_000],
      ["result_handling", 46_000],
      ["settle_emitted", 66_000],
      ["dequeued", 66_004],
      ["committed", 66_010],
    ]);

    const report = ledger.reportTurn(TURN, ms(70_000))!;
    const [call] = report.calls;
    assert.equal(measured(call!.host.permissionCallback), 4);
    assert.equal(measured(call!.host.lockWait), 0);
    assert.equal(measured(call!.host.ingest), 20_000);
    assert.equal(measured(call!.host.queue), 4);
    assert.equal(measured(call!.host.commit), 6);
    assert.equal(call?.host.stream.status, "unavailable");
    assert.deepStrictEqual(call?.user.permissionWait, { status: "not_applicable" });
    assert.equal(report.turn.provenHostMs.ingest, 20_000);
    assert.equal(report.turn.provenHostMs.total, 20_014);
    assert.equal(report.turn.unavailableHostPhases.stream, 1);
    assert.equal(report.turn.slowest[0]?.hostMs, 20_014);
  });

  it("keeps a user's approval wait out of host callback time", () => {
    const ledger = makeToolTimingLedger({ capacity: 16 });
    ledger.beginTurn(TURN, ms(0));
    schedule(ledger, "approved", [
      ["tool_use", 0],
      ["callback_entered", 10],
      ["user_prompted", 12],
      ["callback_returned", 90_000],
      ["result_received", 90_500],
    ]);
    const [call] = ledger.reportTurn(TURN, ms(91_000))!.calls;
    assert.equal(measured(call!.host.permissionCallback), 2);
    assert.equal(measured(call!.user.permissionWait), 89_988);
  });

  it("rejects an end stamp that precedes its start", () => {
    const ledger = makeToolTimingLedger({ capacity: 16 });
    schedule(ledger, "skewed", [
      ["tool_use", 100],
      ["result_received", 50],
    ]);
    const [call] = ledger.reportTurn(TURN, ms(1_000))?.calls ?? [];
    assert.deepStrictEqual(call?.callToResult, { status: "unavailable", reason: "out_of_order" });
  });

  it("emits a completed call once its stream stamp arrives and ignores unknown downstream keys", () => {
    const ledger = makeToolTimingLedger({ capacity: 16 });
    assert.isUndefined(ledger.mark("never-seen", "committed", ms(1)));
    const phases: ReadonlyArray<readonly [ToolTimingPhase, number]> = [
      ["tool_use", 0],
      ["result_received", 10],
      ["settle_emitted", 11],
      ["dequeued", 12],
      ["committed", 13],
    ];
    schedule(ledger, "full", phases);
    const finished = ledger.mark("full", "streamed", ms(15));
    assert.isDefined(finished);
    assert.equal(finished?.final, true);
    assert.equal(measured(finished!.host.stream), 2);
    assert.isUndefined(ledger.reportTurn(TURN, ms(20)));
  });

  it("retains a task still running at turn end and completes its record when it exits", () => {
    const ledger = makeToolTimingLedger({ capacity: 16 });
    ledger.beginTurn(TURN, ms(0));
    schedule(ledger, "bg", [
      ["tool_use", 0],
      ["task_started", 10],
      ["result_received", 20],
    ]);

    const report = ledger.reportTurn(TURN, ms(100))!;
    assert.equal(report.turn.runningTasks, 1);
    assert.equal(report.calls[0]?.final, false);
    assert.equal(report.calls[0]?.runner.execution.status, "unavailable");

    const finished = ledger.mark("bg", "task_ended", ms(30_010), { taskStatus: "failed" });
    assert.equal(finished?.final, true);
    assert.equal(measured(finished!.runner.execution), 30_000);
    assert.equal(finished?.providerReported.taskStatus, "failed");
    assert.isUndefined(ledger.reportTurn(TURN, ms(31_000)));
  });

  it("reports calls it had to drop instead of silently shrinking the sample", () => {
    const ledger = makeToolTimingLedger({ capacity: 2 });
    ledger.beginTurn(TURN, ms(0));
    for (const key of ["x", "y", "z"]) {
      schedule(ledger, key, [
        ["tool_use", 0],
        ["result_received", 5],
      ]);
    }
    const report = ledger.reportTurn(TURN, ms(10))!;
    assert.equal(report.turn.droppedCalls, 1);
    assert.equal(report.turn.calls, 2);
  });

  it("keeps the first value of a fact so a later message cannot rewrite it", () => {
    const ledger = makeToolTimingLedger({ capacity: 4 });
    ledger.mark("k", "tool_use", ms(0), { turnId: TURN, providerTaskDurationMs: 10 });
    ledger.mark("k", "task_started", ms(1), { providerTaskDurationMs: 99 });
    ledger.mark("k", "task_ended", ms(11));
    const [call] = ledger.reportTurn(TURN, ms(20))!.calls;
    assert.equal(call?.providerReported.taskDurationMs, 10);
  });
});
