import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { RunLeaseBroker, type RunContext } from "./broker.ts";

const context = (workspaceId: string): RunContext => ({
  authority: "https://example.test",
  workspaceId,
  accountId: "account",
  accountEpoch: "1",
  sessionId: `session-${workspaceId}`,
  runId: `run-${workspaceId}`,
  target: "builder",
  revocation: "1",
});
NodeTest.test("leases isolate concurrent cancellation and account epoch changes", async () => {
  const a = context("a"),
    b = context("b");
  const current = new Map([
    [a.workspaceId, a],
    [b.workspaceId, b],
  ]);
  const listeners = new Set<() => void>();
  const broker = new RunLeaseBroker({
    current: (c) => current.get(c.workspaceId) ?? null,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  });
  const one = broker.issue(a),
    two = broker.issue(b);
  NodeAssert.ok(one.ok && two.ok);
  let resolveA!: () => void;
  const started = new Promise<void>((resolve) => {
    resolveA = resolve;
  });
  const running = broker.execute(one.value, async (_, signal) => {
    resolveA();
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    return "late";
  });
  await started;
  broker.release(one.value);
  NodeAssert.deepEqual(await running, { ok: false, reason: "revoked" });
  NodeAssert.deepEqual(await broker.execute(two.value, async (c) => c.workspaceId), {
    ok: true,
    value: "b",
  });
  const three = broker.issue(a);
  NodeAssert.ok(three.ok);
  current.set("a", { ...a, accountEpoch: "2" });
  for (const listener of listeners) listener();
  NodeAssert.deepEqual(await broker.execute(three.value, async () => "wrong"), {
    ok: false,
    reason: "unavailable",
  });
  NodeAssert.deepEqual(await broker.execute(two.value, async (c) => c.runId), {
    ok: true,
    value: "run-b",
  });
  NodeAssert.deepEqual(broker.issue(null), { ok: false, reason: "unavailable" });
  NodeAssert.deepEqual(broker.issue(a), { ok: false, reason: "revoked" });
  broker.close();
  NodeAssert.equal(listeners.size, 0);
});
NodeTest.test("ordinary upstream errors remain errors", async () => {
  const a = context("a");
  const broker = new RunLeaseBroker({ current: () => a, subscribe: () => () => {} });
  const lease = broker.issue(a);
  NodeAssert.ok(lease.ok);
  await NodeAssert.rejects(
    broker.execute(lease.value, async () => {
      throw new Error("upstream");
    }),
    /upstream/,
  );
  broker.close();
});
