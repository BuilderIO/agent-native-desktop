import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { ThreadId } from "@t3tools/contracts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as DesktopUpdateSafety from "./DesktopUpdateSafety.ts";

it.effect(
  "defers busy updates and bounds an idle pause without an old timer releasing a new pause",
  () => {
    let busy = true;
    return Effect.scoped(
      Effect.gen(function* () {
        const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
        const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
        assert.isNull(yield* safety.prepare);
        busy = false;
        const first = yield* safety.prepare;
        assert.isNotNull(first);
        if (first === null) return;
        yield* TestClock.adjust("10 seconds");
        yield* safety.cancel(first);
        const second = yield* safety.prepare;
        assert.isNotNull(second);
        if (second === null) return;
        yield* safety.cancel(first);
        yield* TestClock.adjust("20 seconds");
        assert.isTrue(Option.isNone(yield* executor.tryPause));
        const entered = yield* Deferred.make<void>();
        const queued = yield* executor
          .withLock(ThreadId.make("queued"), Deferred.succeed(entered, undefined))
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("10 seconds");
        yield* Deferred.await(entered);
        yield* Fiber.join(queued);
        yield* safety.cancel(second);
      }),
    ).pipe(
      Effect.provide(
        DesktopUpdateSafety.layer.pipe(
          Layer.provideMerge(ThreadCommandExecutor.layer),
          Layer.provide(
            Layer.mock(ProjectionStore.ProjectionStoreV2, {
              hasUpdateBlockingWork: Effect.sync(() => busy),
            }),
          ),
          Layer.provide(NodeCrypto.layer),
        ),
      ),
    );
  },
);
