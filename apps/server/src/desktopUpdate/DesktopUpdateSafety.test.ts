import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as AppActionApprovalState from "../agentNativeApps/AppActionApprovalState.ts";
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
          Layer.provide(AppActionApprovalState.layer),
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

it.effect(
  "waits for an app approval card after its turn ends, until it is answered or expires",
  () =>
    Effect.gen(function* () {
      const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const approvals = yield* AppActionApprovalState.AppActionApprovalState;
      const threadId = ThreadId.make("card");
      const showCard = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        yield* approvals.set(threadId, [
          { id: "hold", headline: "Update 3 events", expiresAt: now + 600_000 },
        ]);
      });
      const restartsNow = Effect.gen(function* () {
        const token = yield* safety.prepare;
        if (token !== null) yield* safety.cancel(token);
        return token !== null;
      });

      yield* showCard;
      assert.isFalse(yield* restartsNow);
      const resume = yield* executor.tryPause;
      assert.isTrue(Option.isSome(resume), "a refused update must not leave commands paused");
      if (Option.isSome(resume)) yield* resume.value;

      yield* approvals.set(threadId, []);
      assert.isTrue(yield* restartsNow);

      yield* showCard;
      yield* TestClock.adjust("9 minutes");
      assert.isFalse(yield* restartsNow);
      yield* TestClock.adjust("1 minute");
      assert.isTrue(yield* restartsNow);
    }).pipe(
      Effect.provide(
        DesktopUpdateSafety.layer.pipe(
          Layer.provideMerge(ThreadCommandExecutor.layer),
          Layer.provideMerge(AppActionApprovalState.layer),
          Layer.provide(
            Layer.mock(ProjectionStore.ProjectionStoreV2, {
              hasUpdateBlockingWork: Effect.succeed(false),
            }),
          ),
          Layer.provide(NodeCrypto.layer),
        ),
      ),
    ),
);

it.effect("stops confirming a pause once a turn resumes in another window, or it lapses", () =>
  Effect.gen(function* () {
    const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
    const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const resume = executor.withLock(ThreadId.make("window-b"), Effect.void);

    const first = (yield* safety.prepare)!;
    assert.isTrue(yield* safety.confirm(first));
    const waiting = yield* resume.pipe(Effect.forkChild);
    yield* Effect.yieldNow;
    assert.isFalse(yield* safety.confirm(first));
    // Giving up on the wait does not make the restart safe again.
    yield* Fiber.interrupt(waiting);
    assert.isFalse(yield* safety.confirm(first));
    yield* safety.cancel(first);

    const second = (yield* safety.prepare)!;
    assert.isTrue(yield* safety.confirm(second));
    assert.isFalse(yield* safety.confirm(first));
    yield* TestClock.adjust("30 seconds");
    assert.isFalse(yield* safety.confirm(second));
  }).pipe(
    Effect.provide(
      DesktopUpdateSafety.layer.pipe(
        Layer.provideMerge(ThreadCommandExecutor.layer),
        Layer.provide(AppActionApprovalState.layer),
        Layer.provide(
          Layer.mock(ProjectionStore.ProjectionStoreV2, {
            hasUpdateBlockingWork: Effect.succeed(false),
          }),
        ),
        Layer.provide(NodeCrypto.layer),
      ),
    ),
  ),
);

it.effect("refuses to confirm a pause once work has started outside a thread lock", () => {
  let busy = false;
  return Effect.gen(function* () {
    const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
    const token = (yield* safety.prepare)!;
    busy = true;
    assert.isFalse(yield* safety.confirm(token));
    busy = false;
    assert.isTrue(yield* safety.confirm(token));
  }).pipe(
    Effect.provide(
      DesktopUpdateSafety.layer.pipe(
        Layer.provide(ThreadCommandExecutor.layer),
        Layer.provide(AppActionApprovalState.layer),
        Layer.provide(
          Layer.mock(ProjectionStore.ProjectionStoreV2, {
            hasUpdateBlockingWork: Effect.sync(() => busy),
          }),
        ),
        Layer.provide(NodeCrypto.layer),
      ),
    ),
  );
});

it.effect("waits for a provider follow-up until the worker has settled it", () =>
  Effect.gen(function* () {
    const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
    const followUps = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const restartsNow = Effect.gen(function* () {
      const token = yield* safety.prepare;
      if (token !== null) yield* safety.cancel(token);
      return token !== null;
    });
    yield* followUps.offer({
      threadId: ThreadId.make("parent"),
      providerThreadId: ProviderThreadId.make("parent-provider-thread"),
      driver: ProviderDriverKind.make("codex"),
      detail: null,
    });
    assert.isFalse(yield* restartsNow, "queued");
    const tracked = yield* followUps.take;
    tracked.release();
    assert.isFalse(yield* restartsNow, "taken but not yet dispatched");
    tracked.settle();
    assert.isTrue(yield* restartsNow);
  }).pipe(
    Effect.provide(
      DesktopUpdateSafety.layer.pipe(
        Layer.provide(ThreadCommandExecutor.layer),
        Layer.provideMerge(ProviderContinuationRequests.layer),
        Layer.provide(AppActionApprovalState.layer),
        Layer.provide(
          Layer.mock(ProjectionStore.ProjectionStoreV2, {
            hasUpdateBlockingWork: Effect.succeed(false),
          }),
        ),
        Layer.provide(NodeCrypto.layer),
      ),
    ),
  ),
);
