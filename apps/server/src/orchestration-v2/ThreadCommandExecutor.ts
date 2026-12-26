import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

export class ThreadCommandExecutor extends Context.Service<
  ThreadCommandExecutor,
  KeyedLock.KeyedLock<ThreadId> & {
    readonly tryPause: Effect.Effect<Option.Option<Effect.Effect<void>>>;
    /** Whether any command has run into the current pause, even one that has since given up. */
    readonly pauseHeldWork: Effect.Effect<boolean>;
    /**
     * One thread deletion plans and commits at a time: each decides what its deleted fork
     * sources keep for the forks still alive. A fork takes it too, as it can add to what is kept.
     * Take it before any thread lock.
     */
    readonly withDeletionLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("t3/orchestration-v2/ThreadCommandExecutor") {}

export const make = Effect.gen(function* () {
  const deletion = yield* Semaphore.make(1);
  const keyed = yield* KeyedLock.make<ThreadId>();
  const state = yield* Ref.make({
    active: 0,
    pause: Option.none<Deferred.Deferred<void>>(),
    heldWork: false,
  });
  const enter: Effect.Effect<void> = Effect.suspend(() =>
    Ref.modify(state, (current) =>
      Option.isSome(current.pause)
        ? ([current.pause, { ...current, heldWork: true }] as const)
        : ([
            Option.none<Deferred.Deferred<void>>(),
            { ...current, active: current.active + 1 },
          ] as const),
    ).pipe(
      Effect.flatMap((pause) =>
        Option.isSome(pause)
          ? Deferred.await(pause.value).pipe(Effect.interruptible, Effect.andThen(enter))
          : Effect.void,
      ),
    ),
  );
  return ThreadCommandExecutor.of({
    activeKeys: keyed.activeKeys,
    // Orchestration already traces each command.
    withLock: Effect.fnUntraced(function* <A, E, R>(key: ThreadId, effect: Effect.Effect<A, E, R>) {
      return yield* Effect.acquireUseRelease(
        enter,
        () => keyed.withLock(key, effect),
        () => Ref.update(state, (current) => ({ ...current, active: current.active - 1 })),
      );
    }),
    // Pause only between commands: no lock holder can be waiting for a nested command.
    tryPause: Effect.gen(function* () {
      const pause = yield* Deferred.make<void>();
      const acquired = yield* Ref.modify(state, (current) =>
        current.active === 0 && Option.isNone(current.pause)
          ? ([true, { ...current, pause: Option.some(pause), heldWork: false }] as const)
          : ([false, current] as const),
      );
      if (!acquired) return Option.none<Effect.Effect<void>>();
      return Option.some(
        Ref.update(state, (current) => ({ ...current, pause: Option.none() })).pipe(
          Effect.andThen(Deferred.succeed(pause, undefined)),
          Effect.asVoid,
        ),
      );
    }),
    pauseHeldWork: Ref.get(state).pipe(Effect.map((current) => current.heldWork)),
    withDeletionLock: Effect.fn("ThreadCommandExecutor.withDeletionLock")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* deletion.withPermit(effect);
    }),
  });
});

export const layer = Layer.effect(ThreadCommandExecutor, make);
