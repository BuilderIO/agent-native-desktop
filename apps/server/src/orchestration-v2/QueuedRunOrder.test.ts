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
      // Reference model: an ordered list of message IDs, with a bookmark left at
      // each pending Send now's old place. Never consult the implementation's positions.
      type Slot = MessageId | { readonly bookmark: MessageId };
      let order: Slot[] = runs.map((r) => r.userMessageId);
      const commands = new Set<MessageId>();
      const expected = () => order.filter((slot): slot is MessageId => typeof slot === "string");
      const bookmark = (id: MessageId) =>
        order.findIndex((slot) => typeof slot !== "string" && slot.bookmark === id);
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
          "park-send",
          "defer",
          "ordinary",
          "start",
          "automatic",
          "send",
          "command",
          "drag",
          "decline",
          "accept",
        ][random(12)];
        const moving = visible[random(visible.length)];
        const returning = hidden[random(hidden.length)];
        if ((action === "decline" || action === "accept") && returning) {
          actions.push(action + " " + returning.userMessageId);
          history.push(returning);
          const mark = bookmark(returning.userMessageId);
          if (mark >= 0) order.splice(mark, 1);
          if (action === "accept") {
            runs = runs.filter((r) => r !== returning);
            order = order.filter((slot) => slot !== returning.userMessageId);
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
            ids(runs) === ids(previous.filter((r) => r !== returning || action !== "accept")),
            "late result moved a message",
          );
        } else if (action === "ordinary") {
          actions.push("declined ordinary steer");
          const position = steerQueuePosition(ordinal, step);
          const added = makeRun();
          order.push(added.userMessageId);
          runs = [...runs, { ...added, queuePosition: position }];
        } else if (
          moving &&
          action === "start" &&
          !moving.steerPromotion &&
          !commands.has(moving.userMessageId)
        ) {
          actions.push("start " + moving.userMessageId);
          order.splice(order.indexOf(moving.userMessageId), 1);
          order.unshift(moving.userMessageId);
          apply(moveQueuedRun(runs, moving, "first"));
        } else if (
          moving &&
          action === "defer" &&
          moving.steerWhenReadyRunId &&
          !commands.has(moving.userMessageId)
        ) {
          actions.push("deliver parked " + moving.userMessageId);
          runs = runs.map((r) => (r === moving ? { ...r, status: "cancelled" } : r));
        } else if (moving && action === "drag" && visible.length > 1) {
          const rest = visible.filter((r) => r !== moving);
          const index = random(rest.length + 1);
          actions.push("drag " + moving.userMessageId + " to " + index);
          // Restore pending requests at their bookmarks before inserting the dragged ID.
          commands.clear();
          const pending = new Set(hidden.map((r) => r.userMessageId));
          const restored = order.flatMap((slot) => {
            if (typeof slot !== "string") return pending.has(slot.bookmark) ? [slot.bookmark] : [];
            return slot === moving.userMessageId || (pending.has(slot) && bookmark(slot) >= 0)
              ? []
              : [slot];
          });
          const before = rest[index];
          order = restored.toSpliced(
            before ? restored.indexOf(before.userMessageId) : restored.length,
            0,
            moving.userMessageId,
          );
          apply(moveQueuedRun(runs, moving, { type: "drag", before }));
          check(
            ids(runs.filter((r) => r.status === "queued")) ===
              ids(rest.toSpliced(index, 0, moving)),
            "drag lost",
          );
          check(
            !runs.some((r) => r.steerPromotion || r.commandFirst || r.steerWhenReadyRunId),
            "stale priority after drag",
          );
        } else if (
          moving &&
          (action === "command" ||
            action === "send" ||
            action === "park-send" ||
            action === "automatic") &&
          (!moving.steerPromotion || action === "park-send" || action === "send") &&
          !commands.has(moving.userMessageId)
        ) {
          actions.push(action + " " + moving.userMessageId);
          if (action === "command") {
            commands.add(moving.userMessageId);
            order.splice(order.indexOf(moving.userMessageId), 1);
            order.unshift(moving.userMessageId);
            apply(moveQueuedRun(runs, moving, "command"));
            check(runs[0]?.id === moving.id, "command did not lead");
          } else {
            if (
              (action === "send" || action === "park-send") &&
              bookmark(moving.userMessageId) < 0
            ) {
              const id = moving.userMessageId;
              const oldIndex = order.indexOf(id);
              const earlier = new Set<MessageId>(commands);
              for (const slot of order.slice(0, oldIndex)) {
                if (typeof slot !== "string") earlier.add(slot.bookmark);
              }
              order[oldIndex] = { bookmark: id };
              const insert =
                order.findLastIndex((slot) => typeof slot === "string" && earlier.has(slot)) + 1;
              order.splice(insert, 0, id);
            }
            if (action === "send" || action === "park-send") {
              apply(moveQueuedRun(runs, moving, { type: "send-now", targetRunId }));
            }
            runs = runs.map((r) =>
              r.id !== moving.id
                ? r
                : action === "park-send"
                  ? { ...r, steerWhenReadyRunId: targetRunId }
                  : { ...r, status: "cancelled" },
            );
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
          order.push(added.userMessageId);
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
          ids(runs) === expected().join(",") && new Set(expected()).size === runs.length,
          "lost, duplicated or misordered message; expected " + expected().join(","),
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
