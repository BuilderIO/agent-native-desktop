import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

// Stored queue positions only order runs within one of these lanes; nothing keeps them comparable
// across lanes, so each lane is ordered by itself.
const LANES = ["completion", "notification", "message"] as const;

function queueLane(
  message: Pick<OrchestrationV2ConversationMessage, "delegatedCompletion" | "notification">,
): (typeof LANES)[number] {
  if (message.delegatedCompletion !== undefined) return "completion";
  return message.notification === undefined ? "message" : "notification";
}

/** A delegated completion or wake notification: delivered in request order, never moved by hand. */
export function isAutomaticCompletionRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  run: OrchestrationV2Run,
): boolean {
  return projection.messages.some(
    (message) => message.id === run.userMessageId && queueLane(message) !== "message",
  );
}

// Promoted commands lead, then overlapping Send now requests in their original order.
// Ordinary, automatic and parked steers keep their slots. Each message owns just one.
// A later drag supersedes pending promotions and places the moved message at its target.
// A late decline reveals the current slot without undoing later actions.

// Positions are sort keys. A promoted run keeps its own in case its steer comes back, so nothing may
// number the queue from 1 again while a steer is out. Each run ordinal has room for a million moves
// and then for every steer of a turn, whose items are numbered from `run ordinal * 1_000_000`.
const QUEUE_GAP = 2_000_000;

/** The place behind everything sent so far. */
export const lastQueuePosition = (runOrdinal: number): number => runOrdinal * QUEUE_GAP;

/** A returning promotion reveals its current slot. An ordinary steer stays
 * behind the runs sent before it, in send order. */
export const steerQueuePosition = (
  afterRunOrdinal: number,
  itemOrdinal: number,
  promotion?: OrchestrationV2Run,
): number =>
  promotion?.queuePosition ?? (afterRunOrdinal + 0.5) * QUEUE_GAP + (itemOrdinal % 1_000_000);

const positionOf = (run: OrchestrationV2Run): number => run.queuePosition ?? run.ordinal;

const byQueuePosition = (left: OrchestrationV2Run, right: OrchestrationV2Run): number =>
  positionOf(left) - positionOf(right) || left.ordinal - right.ordinal;

/** Repeated attempts share a message. Only a queued run or its latest
 * outstanding delivery has a place in the queue. */
export function currentQueueSlots(
  runs: ReadonlyArray<OrchestrationV2Run>,
  waiting: ReadonlySet<MessageId>,
): ReadonlyArray<OrchestrationV2Run> {
  const latest = new Map<MessageId, OrchestrationV2Run>();
  for (const run of runs) {
    if ((latest.get(run.userMessageId)?.ordinal ?? 0) < run.ordinal)
      latest.set(run.userMessageId, run);
  }
  return [...latest.values()].filter(
    (r) =>
      r.status === "queued" ||
      (r.status === "cancelled" && r.queuePosition != null && waiting.has(r.userMessageId)),
  );
}

type QueueMove =
  | "first"
  | "command"
  | { readonly type: "send-now"; readonly targetRunId: OrchestrationV2Run["id"] }
  | { readonly type: "drag"; readonly before: OrchestrationV2Run | undefined };

/** Resolve one user action against the visible and outstanding slots. Only return
 * changed runs so order and reservations are persisted in the same transaction. */
export function moveQueuedRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  moving: OrchestrationV2Run,
  action: QueueMove,
): ReadonlyArray<OrchestrationV2Run> {
  const changes = new Map<OrchestrationV2Run["id"], OrchestrationV2Run>();
  const slots = runs.map<OrchestrationV2Run>((run) => {
    if (
      typeof action === "string" ||
      action.type !== "drag" ||
      (!run.steerPromotion && !run.commandFirst && !run.steerWhenReadyRunId)
    )
      return run;
    const { steerPromotion, commandFirst: _, steerWhenReadyRunId: _parked, ...rest } = run;
    const restored = {
      ...rest,
      queuePosition:
        run.status === "cancelled" && steerPromotion
          ? steerPromotion.originalPosition
          : positionOf(run),
    };
    changes.set(run.id, restored);
    return restored;
  });
  const others = slots
    .filter((run) => run.id !== moving.id && (run.status === "queued" || run.queuePosition != null))
    .toSorted(byQueuePosition);
  let index = 0;
  let target = 0;
  if (action === "command") {
    changes.set(moving.id, { ...moving, commandFirst: true });
  } else if (action !== "first" && action.type === "send-now") {
    // A second click while the same delivery waits for startup is idempotent.
    // Its current position is the reservation, not its original place.
    if (moving.steerPromotion?.targetRunId === action.targetRunId) return [];
    const originalPosition = positionOf(moving);
    const { targetRunId } = action;
    // Insert immediately after the last prior reservation, even if another
    // request in that group has already returned to the visible queue.
    index =
      others.findLastIndex(
        (r) =>
          r.commandFirst === true ||
          (r.steerPromotion?.targetRunId === targetRunId &&
            r.steerPromotion.originalPosition < originalPosition),
      ) + 1;
    changes.set(moving.id, { ...moving, steerPromotion: { targetRunId, originalPosition } });
  } else if (action !== "first") {
    const { before } = action;
    index = before === undefined ? others.length : others.findIndex((r) => r.id === before.id);
    // Leave room before the target for ordinary steers sent before it.
    target = before === undefined ? 0 : positionOf(before) - 1;
  }
  const preceding = others[index - 1];
  const insertAt = Math.max(target, preceding ? positionOf(preceding) + 1 : 1);
  const inserted = changes.get(moving.id) ?? moving;
  // An outstanding promotion has two places: its delivery slot and the bookmark
  // a drag would restore. Make room in the same coordinate space for both.
  const occupied = new Set(others.map(positionOf));
  for (const run of [...others, inserted]) {
    if (run.steerPromotion) occupied.add(run.steerPromotion.originalPosition);
  }
  let free = insertAt;
  while (occupied.has(free)) free++;
  const shift = (position: number) =>
    position >= insertAt && position < free ? position + 1 : position;
  for (const run of [...others, inserted]) {
    const queuePosition = run === inserted ? insertAt : shift(positionOf(run));
    const promotion = run.steerPromotion;
    if (promotion && shift(promotion.originalPosition) !== promotion.originalPosition) {
      changes.set(run.id, {
        ...run,
        queuePosition,
        steerPromotion: { ...promotion, originalPosition: shift(promotion.originalPosition) },
      });
    } else if (queuePosition !== run.queuePosition) {
      changes.set(run.id, { ...run, queuePosition });
    }
  }
  return [...changes.values()];
}

export function queuedRunsInDeliveryOrder(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
): ReadonlyArray<OrchestrationV2Run> {
  const queued = projection.runs.filter((run) => run.status === "queued");
  if (queued.length < 2) return queued;

  const queuedIds = new Set(queued.map((run) => run.userMessageId));
  const laneByMessageId = new Map<MessageId, (typeof LANES)[number]>();
  for (const message of projection.messages) {
    if (queuedIds.has(message.id)) laneByMessageId.set(message.id, queueLane(message));
  }
  queued.sort(byQueuePosition);
  const laneOf = (run: OrchestrationV2Run) => laneByMessageId.get(run.userMessageId) ?? "message";
  if (queued.every((run) => laneOf(run) === "message")) return queued;
  const lanes = LANES.map((lane) => ({
    runs: queued.filter((run) => laneOf(run) === lane),
    index: 0,
  }));
  // Each lane keeps its queue order and the lanes interleave by request time, so no kind can
  // hold another back while more of it keeps arriving.
  const ordered: Array<OrchestrationV2Run> = [];
  for (;;) {
    let next:
      | { readonly lane: (typeof lanes)[number]; readonly run: OrchestrationV2Run }
      | undefined;
    for (const lane of lanes) {
      const run = lane.runs[lane.index];
      if (
        run !== undefined &&
        (next === undefined ||
          DateTime.toEpochMillis(run.requestedAt) < DateTime.toEpochMillis(next.run.requestedAt))
      ) {
        next = { lane, run };
      }
    }
    if (next === undefined) return ordered;
    ordered.push(next.run);
    next.lane.index += 1;
  }
}
