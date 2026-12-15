import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as AppActionApprovalState from "../agentNativeApps/AppActionApprovalState.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";

export class DesktopUpdateSafety extends Context.Service<
  DesktopUpdateSafety,
  {
    readonly prepare: Effect.Effect<string | null>;
    /** False once the pause has lapsed, work is waiting on it, or other work has started. */
    readonly confirm: (token: string) => Effect.Effect<boolean>;
    readonly cancel: (token: string) => Effect.Effect<void>;
  }
>()("t3/desktopUpdate/DesktopUpdateSafety") {}

export const layer = Layer.effect(
  DesktopUpdateSafety,
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const approvals = yield* AppActionApprovalState.AppActionApprovalState;
    const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const followUps = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const scope = yield* Scope.Scope;
    const mutex = yield* Semaphore.make(1);
    const release = yield* Ref.make(
      Option.none<{ readonly token: string; readonly resume: Effect.Effect<void> }>(),
    );
    const cancel = Ref.getAndSet(release, Option.none()).pipe(
      Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: (lease) => lease.resume })),
    );
    yield* Effect.addFinalizer(() => cancel);
    // Read saved work before queued follow-ups: a follow-up is offered before the agent it reports
    // is saved as ended, so one of the two always shows.
    const unfinishedWork = store.hasUpdateBlockingWork.pipe(
      Effect.orElseSucceed(() => true),
      Effect.flatMap((saved) =>
        saved ? Effect.succeed(true) : (followUps.hasUnsettled ?? Effect.succeed(false)),
      ),
    );
    // An app approval card outlives its turn and is held in memory, so a restart would drop it.
    const busy = Effect.suspend(() =>
      approvals.snapshot().some((thread) => thread.approvals.length > 0)
        ? Effect.succeed(true)
        : unfinishedWork,
    );
    return DesktopUpdateSafety.of({
      confirm: Effect.fn("DesktopUpdateSafety.confirm")((token: string) =>
        mutex.withPermit(
          Effect.gen(function* () {
            const current = yield* Ref.get(release);
            if (Option.isNone(current) || current.value.token !== token) return false;
            // Some work starts before it reaches a thread lock, so look for it again.
            if (yield* busy) return false;
            return !(yield* executor.pauseHeldWork);
          }),
        ),
      ),
      cancel: Effect.fn("DesktopUpdateSafety.cancel")((token: string) =>
        mutex.withPermit(
          Ref.get(release).pipe(
            Effect.flatMap((current) =>
              Option.isSome(current) && current.value.token === token ? cancel : Effect.void,
            ),
          ),
        ),
      ),
      prepare: mutex.withPermit(
        Effect.gen(function* () {
          if (Option.isSome(yield* Ref.get(release))) return null;
          const paused = yield* executor.tryPause;
          if (Option.isNone(paused)) return null;
          if (yield* busy) {
            yield* paused.value;
            return null;
          }
          const token = yield* random.uuidV4().pipe(Effect.orDie);
          yield* Ref.set(release, Option.some({ token, resume: paused.value }));
          // A lost desktop must never leave command admission paused indefinitely.
          yield* Effect.sleep("30 seconds").pipe(
            Effect.andThen(
              mutex.withPermit(
                Ref.get(release).pipe(
                  Effect.flatMap((current) =>
                    Option.isSome(current) && current.value.token === token ? cancel : Effect.void,
                  ),
                ),
              ),
            ),
            Effect.forkIn(scope),
          );
          return token;
        }).pipe(Effect.uninterruptible),
      ),
    });
  }),
);
