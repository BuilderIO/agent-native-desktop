import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as BrowserApprovals from "./BrowserApprovals.ts";

const threadId = ThreadId.make("thread-1");
const question = {
  threadId,
  kind: "action",
  site: "shop.example.com",
  summary: 'Click "Place order"',
} as const;

const layer = BrowserApprovals.layer.pipe(
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** The first card the user would see: the state stream emits when one is put up. */
const onlyCard = Effect.gen(function* () {
  const approvals = yield* BrowserApprovals.BrowserApprovals;
  const shown = yield* BrowserApprovals.stateStream(approvals).pipe(
    Stream.filter((state) => state.pending.length > 0),
    Stream.runHead,
  );
  const card = Option.getOrUndefined(shown)?.pending[0];
  if (card === undefined) return yield* Effect.die("The approvals stream ended before a card.");
  return card;
});

describe("BrowserApprovals", () => {
  it.effect("holds a call until the user answers the card", () =>
    Effect.gen(function* () {
      const approvals = yield* BrowserApprovals.BrowserApprovals;
      const asked = yield* approvals.ask(question).pipe(Effect.forkChild);
      const card = yield* onlyCard;
      expect(card).toMatchObject({ kind: "action", site: "shop.example.com" });
      const after = yield* approvals.respond({
        threadId,
        approvalId: card.approvalId,
        decision: "allow",
      });
      expect(after.pending).toEqual([]);
      expect(yield* Fiber.join(asked)).toBe("allowed");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("shows one card for the same question asked twice", () =>
    Effect.gen(function* () {
      const approvals = yield* BrowserApprovals.BrowserApprovals;
      const first = yield* approvals.ask(question).pipe(Effect.forkChild);
      const second = yield* approvals.ask(question).pipe(Effect.forkChild);
      const card = yield* onlyCard;
      yield* Effect.yieldNow;
      expect((yield* approvals.state).pending).toHaveLength(1);
      yield* approvals.respond({ threadId, approvalId: card.approvalId, decision: "deny" });
      expect([yield* Fiber.join(first), yield* Fiber.join(second)]).toEqual(["denied", "denied"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps an answer given between the agent's calls for the call that repeats it", () =>
    Effect.gen(function* () {
      const approvals = yield* BrowserApprovals.BrowserApprovals;
      // The agent's call gave up waiting, the user then answered, and the agent calls again.
      const waiting = yield* approvals.ask(question).pipe(Effect.forkChild);
      const card = yield* onlyCard;
      yield* Fiber.interrupt(waiting);
      yield* approvals.respond({ threadId, approvalId: card.approvalId, decision: "allow" });
      expect(yield* approvals.ask(question)).toBe("allowed");
      // The answer was for that one repeat: asking again is a new question.
      const again = yield* approvals.ask(question).pipe(Effect.forkChild);
      expect((yield* onlyCard).approvalId).not.toBe(card.approvalId);
      yield* Fiber.interrupt(again);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("remembers a site as allowed or blocked only when asked about a site", () =>
    Effect.gen(function* () {
      const approvals = yield* BrowserApprovals.BrowserApprovals;
      const settings = yield* ServerSettings.ServerSettingsService;
      const site = { ...question, kind: "site", summary: "Use shop.example.com" } as const;
      const asked = yield* approvals.ask(site).pipe(Effect.forkChild);
      const card = yield* onlyCard;
      yield* approvals.respond({ threadId, approvalId: card.approvalId, decision: "allowSite" });
      expect(yield* Fiber.join(asked)).toBe("allowed");
      expect((yield* settings.getSettings).browserSitePolicies).toEqual({
        "shop.example.com": "allow",
      });
      expect(yield* approvals.siteGranted(threadId, "shop.example.com")).toBe(true);
      expect(yield* approvals.siteGranted(ThreadId.make("thread-2"), "shop.example.com")).toBe(
        false,
      );

      const step = yield* approvals.ask(question).pipe(Effect.forkChild);
      const stepCard = yield* onlyCard;
      const refused = yield* approvals
        .respond({ threadId, approvalId: stepCard.approvalId, decision: "blockSite" })
        .pipe(Effect.flip);
      expect(refused._tag).toBe("BrowserApprovalError");
      yield* approvals.respond({ threadId, approvalId: stepCard.approvalId, decision: "deny" });
      expect(yield* Fiber.join(step)).toBe("denied");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("does not take an answer for another thread's card", () =>
    Effect.gen(function* () {
      const approvals = yield* BrowserApprovals.BrowserApprovals;
      const asked = yield* approvals.ask(question).pipe(Effect.forkChild);
      const card = yield* onlyCard;
      const refused = yield* approvals
        .respond({
          threadId: ThreadId.make("thread-2"),
          approvalId: card.approvalId,
          decision: "allow",
        })
        .pipe(Effect.flip);
      expect(refused._tag).toBe("BrowserApprovalError");
      yield* Fiber.interrupt(asked);
    }).pipe(Effect.provide(layer)),
  );
});
