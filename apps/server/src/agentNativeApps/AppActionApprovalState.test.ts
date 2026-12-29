import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as TestClock from "effect/testing/TestClock";

import * as AppActionApprovalState from "./AppActionApprovalState.ts";

it.effect(
  "shares holds across subscribers, expires independently, and rejects late deleted-thread updates",
  () =>
    Effect.gen(function* () {
      const state = yield* AppActionApprovalState.AppActionApprovalState;
      const first = yield* state.subscribe;
      const second = yield* state.subscribe;
      const threadId = ThreadId.make("held-thread");
      const a = { id: "a", headline: "Send an email", expiresAt: 1000 };
      const b = { id: "b", headline: "Delete this event", expiresAt: 2000 };
      yield* state.set(threadId, [a, b]);
      expect(yield* PubSub.take(first)).toEqual(yield* PubSub.take(second));
      const restarted = yield* AppActionApprovalState.AppActionApprovalState.pipe(
        Effect.provide(Layer.fresh(AppActionApprovalState.layer)),
      );
      expect(restarted.snapshot()).toEqual([]);
      yield* state.set(threadId, [b, a]);
      expect(yield* PubSub.takeUpTo(first, 10)).toEqual([]);
      yield* TestClock.adjust("1 second");
      expect(yield* PubSub.take(first)).toEqual({
        threadId,
        approvals: [{ id: b.id, headline: b.headline }],
      });
      expect(yield* PubSub.take(second)).toEqual({
        threadId,
        approvals: [{ id: b.id, headline: b.headline }],
      });
      yield* state.remove(threadId);
      expect(yield* PubSub.take(first)).toEqual({ threadId, approvals: [] });
      yield* state.set(threadId, [{ ...b, expiresAt: 5000 }]);
      yield* TestClock.adjust("5 seconds");
      expect(state.snapshot()).toEqual([]);
      expect(yield* PubSub.takeUpTo(first, 10)).toEqual([]);
    }).pipe(Effect.provide(AppActionApprovalState.layer)),
);
