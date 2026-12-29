import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

it.effect("refuses to pause during a command and resumes queued commands after a pause", () =>
  Effect.gen(function* () {
    const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const entered = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const command = yield* executor
      .withLock(
        ThreadId.make("one"),
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(finish))),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(entered);
    assert.isTrue(Option.isNone(yield* executor.tryPause));
    yield* Deferred.succeed(finish, undefined);
    yield* Fiber.join(command);
    const pause = yield* executor.tryPause;
    assert.isTrue(Option.isSome(pause));
    if (Option.isNone(pause)) return;
    assert.isTrue(Option.isNone(yield* executor.tryPause));
    const cancelled = yield* executor
      .withLock(ThreadId.make("cancelled"), Effect.void)
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* Fiber.interrupt(cancelled);
    const queued = yield* executor
      .withLock(ThreadId.make("two"), Effect.succeed("resumed"))
      .pipe(Effect.forkChild);
    yield* pause.value;
    assert.equal(yield* Fiber.join(queued), "resumed");
  }).pipe(Effect.provide(ThreadCommandExecutor.layer)),
);
