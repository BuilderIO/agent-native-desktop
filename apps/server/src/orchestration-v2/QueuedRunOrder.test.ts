import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import {
  steerQueuePosition,
  currentQueueSlots,
  lastQueuePosition,
  moveQueuedRun,
  queuedRunsInDeliveryOrder,
} from "./QueuedRunOrder.ts";

const at = (time: string) => DateTime.makeUnsafe(`2026-01-01T${time}Z`);
const delegatedCompletion = {
  generation: 1,
  parentRunId: "run:parent",
  taskIds: ["task:child"],
};
const notification = {
  source: { kind: "background_task" },
  outcome: "updated",
  summary: "Background activity updated",
};

describe("queued run delivery order", () => {
  it("preserves message identity, priority and manual order across seeded queue actions", () => {
    const targetRunId = RunId.make("target");
    const ids = (runs: readonly OrchestrationV2Run[]) => runs.map((r) => r.userMessageId).join(",");
    for (let seed = 1; seed <= 1024; seed++) {
      let state = seed;
      const random = (n: number) => {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        return Math.floor((state / 4294967296) * n);
      };
      let ordinal = 1;
      const makeRun = () => {
        const id = String(++ordinal);
        return {
          id: RunId.make(id),
          userMessageId: MessageId.make(id),
          ordinal,
          status: "queued",
          queuePosition: lastQueuePosition(ordinal),
        } as OrchestrationV2Run;
      };
      let runs = Array.from({ length: 5 }, makeRun);
      const history: OrchestrationV2Run[] = [];
      const messages = new Set(runs.map((r) => r.userMessageId));
      const actions: string[] = [];
      const check = (ok: boolean, rule: string) => {
        if (!ok)
          throw new Error(`seed=${seed} ${rule} after ${actions.join(" / ")}. Order: ${ids(runs)}`);
      };
      const apply = (changes: readonly OrchestrationV2Run[]) => {
        runs = runs
          .map((r) => changes.find((change) => change.id === r.id) ?? r)
          .sort((a, b) => Number(a.queuePosition) - Number(b.queuePosition));
      };
      for (let step = 0; step < 24; step++) {
        const previous = runs;
        const visible = runs.filter((r) => r.status === "queued");
        const hidden = runs.filter((r) => r.status === "cancelled");
        const action = [
          "queue",
          "park",
          "automatic",
          "send",
          "command",
          "drag",
          "decline",
          "accept",
        ][random(8)];
        const moving = visible[random(visible.length)];
        const returning = hidden[random(hidden.length)];
        if ((action === "decline" || action === "accept") && returning) {
          actions.push(action + " " + returning.userMessageId);
          history.push(returning);
          if (action === "accept") {
            runs = runs.filter((r) => r !== returning);
            messages.delete(returning.userMessageId);
          } else {
            // A late decline creates a fresh run for the same message, at its current slot.
            runs = runs
              .map((r) =>
                r === returning
                  ? {
                      ...makeRun(),
                      userMessageId: r.userMessageId,
                      queuePosition: steerQueuePosition(ordinal, step, r),
                    }
                  : r,
              )
              .sort((a, b) => Number(a.queuePosition) - Number(b.queuePosition));
          }
          check(
            ids(runs) === ids(previous.filter((r) => messages.has(r.userMessageId))),
            "late result moved a message",
          );
        } else if (moving && action === "drag" && visible.length > 1) {
          const rest = visible.filter((r) => r !== moving);
          const index = random(rest.length + 1);
          actions.push("drag " + moving.userMessageId + " to " + index);
          apply(moveQueuedRun(runs, moving, { type: "drag", before: rest[index] }));
          check(
            ids(runs.filter((r) => r.status === "queued")) ===
              ids(rest.toSpliced(index, 0, moving)),
            "drag lost",
          );
          check(!runs.some((r) => r.steerPromotion || r.commandFirst), "stale priority after drag");
        } else if (
          moving &&
          (action === "command" || action === "send" || action === "automatic") &&
          !moving.commandFirst
        ) {
          actions.push(action + " " + moving.userMessageId);
          if (action === "command") {
            apply(moveQueuedRun(runs, moving, "command"));
            check(runs[0]?.id === moving.id, "command did not lead");
          } else {
            if (action === "send") {
              apply(moveQueuedRun(runs, moving, { type: "send-now", targetRunId }));
              const rank = runs.findIndex((r) => r.id === moving.id);
              const prefix = runs.slice(0, rank);
              check(
                rank === 0 ||
                  prefix.at(-1)?.commandFirst === true ||
                  prefix.at(-1)?.steerPromotion !== undefined,
                "ordinary message jumped ahead",
              );
              for (const [i, other] of runs.entries()) {
                if (other.id === moving.id) continue;
                if (other.commandFirst) check(i < rank, "passed a promoted command");
                else if (other.steerPromotion) {
                  const cameFirst =
                    other.steerPromotion.originalPosition < Number(moving.queuePosition);
                  check(i < rank === cameFirst, "overlap reversed");
                }
              }
            }
            runs = runs.map((r) => (r.id === moving.id ? { ...r, status: "cancelled" } : r));
            if (action === "automatic")
              check(ids(runs) === ids(previous), "automatic promotion moved");
          }
          check(
            ids(runs.filter((r) => r.id !== moving.id)) ===
              ids(previous.filter((r) => r !== moving)),
            "other messages reordered",
          );
        } else {
          const added = makeRun();
          actions.push((action === "park" ? "park " : "queue ") + added.userMessageId);
          messages.add(added.userMessageId);
          runs = [
            ...runs,
            action === "park" ? { ...added, steerWhenReadyRunId: targetRunId } : added,
          ];
        }
        const waiting = new Set(
          runs.filter((r) => r.status === "cancelled").map((r) => r.userMessageId),
        );
        const slots = currentQueueSlots([...runs, ...history], waiting);
        check(
          slots.length === runs.length && slots.every((r) => runs.includes(r)),
          "superseded attempt returned",
        );
        check(
          runs.length === messages.size &&
            runs.every((r) => messages.has(r.userMessageId)) &&
            new Set(runs.map((r) => r.userMessageId)).size === messages.size,
          "message lost or duplicated",
        );
        check(
          runs.every(
            (run, i) =>
              Number.isSafeInteger(run.queuePosition) &&
              Number(run.queuePosition) > Number(runs[i - 1]?.queuePosition ?? 0),
          ),
          "duplicate or invalid position",
        );
      }
    }
  });

  it.each([
    ["completions", { delegatedCompletion }],
    ["wake notifications", { notification }],
  ])("delivers %s and queued messages in request order, keeping manual queue order", (_, kind) => {
    const projection = {
      messages: [
        { id: "message:old" },
        { id: "message:moved" },
        { id: "message:earlier-automatic", ...kind },
        { id: "message:later-automatic", ...kind },
      ],
      runs: [
        {
          id: "run:old",
          ordinal: 3,
          queuePosition: 2,
          requestedAt: at("10:00:00"),
          status: "queued",
          userMessageId: "message:old",
        },
        {
          id: "run:moved",
          ordinal: 4,
          queuePosition: 1,
          requestedAt: at("10:02:00"),
          status: "queued",
          userMessageId: "message:moved",
        },
        {
          id: "run:earlier-automatic",
          ordinal: 2,
          queuePosition: 3,
          requestedAt: at("09:59:00"),
          status: "queued",
          userMessageId: "message:earlier-automatic",
        },
        {
          id: "run:later-automatic",
          ordinal: 5,
          queuePosition: 4,
          requestedAt: at("10:03:00"),
          status: "queued",
          userMessageId: "message:later-automatic",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:earlier-automatic",
      "run:moved",
      "run:old",
      "run:later-automatic",
    ]);
  });

  it("keeps manual queue order for queued messages when history holds automatic ones", () => {
    const projection = {
      messages: [
        { id: "message:delivered-wake", notification },
        { id: "message:first" },
        { id: "message:moved" },
      ],
      runs: [
        {
          id: "run:delivered-wake",
          ordinal: 1,
          requestedAt: at("09:00:00"),
          status: "completed",
          userMessageId: "message:delivered-wake",
        },
        {
          id: "run:first",
          ordinal: 2,
          queuePosition: 2,
          requestedAt: at("10:00:00"),
          status: "queued",
          userMessageId: "message:first",
        },
        {
          id: "run:moved",
          ordinal: 3,
          queuePosition: 1,
          requestedAt: at("10:01:00"),
          status: "queued",
          userMessageId: "message:moved",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:moved",
      "run:first",
    ]);
  });

  it("keeps request order for a wake saved behind a later completion", () => {
    // Positions an older server saved after moving the message to the end of the queue: it put
    // completions first and counted the wake as a message.
    const projection = {
      messages: [
        { id: "message:wake", notification },
        { id: "message:user" },
        { id: "message:completion", delegatedCompletion },
      ],
      runs: [
        {
          id: "run:wake",
          ordinal: 1,
          queuePosition: 2,
          requestedAt: at("10:00:00"),
          status: "queued",
          userMessageId: "message:wake",
        },
        {
          id: "run:user",
          ordinal: 2,
          queuePosition: 3,
          requestedAt: at("10:01:00"),
          status: "queued",
          userMessageId: "message:user",
        },
        {
          id: "run:completion",
          ordinal: 3,
          queuePosition: 1,
          requestedAt: at("10:02:00"),
          status: "queued",
          userMessageId: "message:completion",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:wake",
      "run:user",
      "run:completion",
    ]);
  });

  it("keeps a requeued wake ahead of the later wakes it was placed before", () => {
    const projection = {
      messages: [
        { id: "message:requeued", notification },
        { id: "message:waiting", notification },
      ],
      runs: [
        {
          id: "run:waiting",
          ordinal: 1,
          queuePosition: 2,
          requestedAt: at("10:00:00"),
          status: "queued",
          userMessageId: "message:waiting",
        },
        {
          id: "run:requeued",
          ordinal: 2,
          queuePosition: 1,
          requestedAt: at("10:05:00"),
          status: "queued",
          userMessageId: "message:requeued",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:requeued",
      "run:waiting",
    ]);
  });
});
