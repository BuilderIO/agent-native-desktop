import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { withCallerContext, type CallerContext } from "./context.ts";

NodeTest.test(
  "revocation aborts in-flight work and suppresses stale results for each context field",
  async () => {
    const original: CallerContext = {
      authority: "a",
      workspaceId: "w",
      accountId: "a",
      accountEpoch: "1",
      sessionId: "s",
      runId: "r",
      target: "t",
      revocation: "1",
    };
    for (const field of Object.keys(original) as (keyof CallerContext)[]) {
      let current: CallerContext | null = original;
      const listeners = new Set<() => void>();
      const source = {
        current: () => current,
        subscribe: (fn: () => void) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      };
      let release!: () => void;
      let signal!: AbortSignal;
      const result = withCallerContext(source, async (_context, s) => {
        signal = s;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return "stale";
      });
      current = { ...original, [field]: "changed" };
      for (const listener of listeners) listener();
      NodeAssert.equal(signal.aborted, true);
      release();
      NodeAssert.deepEqual(await result, { ok: false, reason: "revoked" });
      NodeAssert.equal(listeners.size, 0);
    }
    NodeAssert.deepEqual(
      await withCallerContext({ current: () => null, subscribe: () => () => {} }, async () => "no"),
      { ok: false, reason: "unavailable" },
    );
  },
);
