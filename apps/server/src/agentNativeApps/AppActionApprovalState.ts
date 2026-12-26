import type { AppActionApprovalSummary } from "@t3tools/contracts/agentNativeApps";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";

interface Hold extends AppActionApprovalSummary {
  readonly expiresAt: number;
}

export class AppActionApprovalState extends Context.Service<
  AppActionApprovalState,
  {
    readonly get: (threadId: ThreadId) => ReadonlyArray<AppActionApprovalSummary>;
    readonly snapshot: () => ReadonlyArray<{
      readonly threadId: ThreadId;
      readonly approvals: ReadonlyArray<AppActionApprovalSummary>;
    }>;
    readonly overlay: (thread: OrchestrationV2ThreadShell) => OrchestrationV2ThreadShell;
    readonly set: (threadId: ThreadId, holds: ReadonlyArray<Hold>) => Effect.Effect<void>;
    readonly remove: (threadId: ThreadId) => Effect.Effect<void>;
    readonly subscribe: Effect.Effect<
      PubSub.Subscription<{
        readonly threadId: ThreadId;
        readonly approvals: ReadonlyArray<AppActionApprovalSummary>;
      }>,
      never,
      Scope.Scope
    >;
    readonly changes: Stream.Stream<{
      readonly threadId: ThreadId;
      readonly approvals: ReadonlyArray<AppActionApprovalSummary>;
    }>;
  }
>()("t3/agentNativeApps/AppActionApprovalState") {}

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const clock = yield* Clock.Clock;
  const changes = yield* PubSub.unbounded<{
    readonly threadId: ThreadId;
    readonly approvals: ReadonlyArray<AppActionApprovalSummary>;
  }>();
  yield* Effect.addFinalizer(() => PubSub.shutdown(changes));
  const records = new Map<ThreadId, ReadonlyArray<Hold>>();
  const deleted = new Set<ThreadId>();
  const lock = yield* Semaphore.make(1);
  const timers = new Map<ThreadId, Fiber.Fiber<void>>();
  const get = (threadId: ThreadId) =>
    (records.get(threadId) ?? [])
      .filter((hold) => hold.expiresAt > clock.currentTimeMillisUnsafe())
      .map(({ id, headline, preCleared }) => ({
        id,
        headline,
        ...(preCleared ? { preCleared: true } : {}),
      }));
  const set = Effect.fn("AppActionApprovalState.set")(
    function* (threadId: ThreadId, input?: ReadonlyArray<Hold>): Effect.fn.Return<void> {
      const now = yield* Clock.currentTimeMillis;
      const previous = records.get(threadId) ?? [];
      const remaining = new Map(
        (deleted.has(threadId) ? [] : (input ?? previous))
          .filter((hold) => hold.expiresAt > now)
          .map((hold) => [hold.id, hold]),
      );
      const holds = previous.flatMap((hold) => {
        const current = remaining.get(hold.id);
        remaining.delete(hold.id);
        return current === undefined ? [] : [current];
      });
      holds.push(...remaining.values());
      const sameSummaries =
        previous.length === holds.length &&
        previous.every(
          (hold, index) =>
            hold.id === holds[index]!.id &&
            hold.headline === holds[index]!.headline &&
            hold.preCleared === holds[index]!.preCleared,
        );
      if (
        sameSummaries &&
        previous.every((hold, index) => hold.expiresAt === holds[index]!.expiresAt)
      )
        return;
      const timer = timers.get(threadId);
      timers.delete(threadId);
      if (timer !== undefined) yield* Fiber.interrupt(timer).pipe(Effect.forkIn(scope));
      if (holds.length === 0) records.delete(threadId);
      else records.set(threadId, holds);
      const summaries = holds.map(({ id, headline, preCleared }) => ({
        id,
        headline,
        ...(preCleared ? { preCleared: true } : {}),
      }));
      if (!sameSummaries) {
        yield* PubSub.publish(changes, { threadId, approvals: summaries });
      }
      if (holds.length > 0) {
        const nextExpiry = Math.min(...holds.map((hold) => hold.expiresAt));
        const fiber = yield* Effect.sleep(nextExpiry - now).pipe(
          Effect.andThen(Effect.suspend(() => set(threadId))),
          Effect.interruptible,
          Effect.forkIn(scope),
        );
        timers.set(threadId, fiber);
      }
    },
    lock.withPermit,
    Effect.uninterruptible,
  );
  return AppActionApprovalState.of({
    get,
    set,
    remove: Effect.fn("AppActionApprovalState.remove")(function* (threadId) {
      deleted.add(threadId);
      yield* set(threadId, []);
    }),
    snapshot: () => [...records.keys()].map((threadId) => ({ threadId, approvals: get(threadId) })),
    overlay: (thread) => {
      const approvals = get(thread.id);
      return approvals.length > 0 ? { ...thread, pendingAppActionApprovals: approvals } : thread;
    },
    subscribe: PubSub.subscribe(changes),
    changes: Stream.fromPubSub(changes),
  });
});

export const layer = Layer.effect(AppActionApprovalState, make);
