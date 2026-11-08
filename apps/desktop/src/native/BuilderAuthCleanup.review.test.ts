import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { createBuilderAuthHostRoute } from "./BuilderAuthHostRoute.ts";

function host(extra: object) {
  return createBuilderAuthHostRoute({
    classify: () => ({ kind: "qa-background" }),
    validateMint: () => ({
      authUrl: "https://example.test/owned",
      callbackUrl: "http://127.0.0.1:1234/owned",
    }),
    leaseId: "owned-lease",
    broker: {
      open: async () => ({ status: "refused" }),
      close: async () => ({ status: "closed" }),
      leaseCheck: async () => ({ status: "owned", leaseId: "owned-lease" }),
      ...extra,
    },
  });
}
NodeTest.test("host consumption preserves unresolved broker obligations", async () => {
  const outstanding = ["unconfirmed-own-open"];
  const route = host({
    settleCleanup: async () => outstanding,
    cleanupFailures: () => outstanding,
    consumeCleanupFailures: () => [],
  });
  const first = await route.dispose();
  NodeAssert.deepEqual(first, { failed: outstanding });
  NodeAssert.deepEqual(route.consumeCleanupFailures(first.failed), { status: "mismatch" });
  NodeAssert.deepEqual(route.pendingCleanupFailures(), outstanding);
  NodeAssert.deepEqual(await route.dispose(), first);
});
for (const phase of [1, 2])
  NodeTest.test(
    `throwing cleanup snapshot ${phase} is sanitized and broker disposal still runs`,
    async () => {
      let reads = 0,
        disposed = 0;
      const route = host({
        cleanupFailures: () => {
          if (++reads === phase) throw new Error("private-upstream-message");
          return [];
        },
        dispose: async () => {
          disposed++;
        },
      });
      const result = await route.dispose();
      NodeAssert.equal(disposed, 1);
      NodeAssert.ok(result.failed.includes("unconfirmed-broker-cleanup"));
      NodeAssert.ok(!JSON.stringify(result).includes("private-upstream-message"));
      NodeAssert.deepEqual(await route.dispose(), result);
    },
  );
NodeTest.test(
  "throwing report consumption preserves obligations without leaking errors",
  async () => {
    const outstanding = ["unconfirmed-own-open"];
    const route = host({
      settleCleanup: async () => outstanding,
      cleanupFailures: () => outstanding,
      consumeCleanupFailures: () => {
        throw new Error("private-upstream-message");
      },
    });
    const result = await route.dispose();
    NodeAssert.deepEqual(route.consumeCleanupFailures(result.failed), { status: "mismatch" });
    NodeAssert.deepEqual(route.pendingCleanupFailures(), outstanding);
  },
);
NodeTest.test("settled report can still be explicitly consumed", async () => {
  let outstanding = ["old-target"];
  const route = host({
    settleCleanup: async () => outstanding,
    cleanupFailures: () => outstanding,
    consumeCleanupFailures: () => {
      const old = outstanding;
      outstanding = [];
      return old;
    },
  });
  const result = await route.dispose();
  NodeAssert.deepEqual(route.consumeCleanupFailures(result.failed), { status: "consumed" });
  NodeAssert.deepEqual(await route.dispose(), { failed: [] });
});
