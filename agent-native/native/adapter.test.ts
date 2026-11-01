import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { GlobalToggle, NativeReadAdapter, type Identity } from "./adapter.ts";

const original = { workspaceId: "workspace-a", accountId: "account-a", runId: "run-a" };
function identities() {
  let current: Identity | null = original;
  const listeners = new Set<() => void>();
  return {
    current: () => current,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    change: (value: Identity | null) => {
      current = value;
      for (const fn of listeners) fn();
    },
    count: () => listeners.size,
  };
}

NodeTest.test(
  "synthetic helper protocol binds registration and each read to workspace, account and run",
  async () => {
    const source = identities();
    const calls: unknown[] = [];
    const adapter = new NativeReadAdapter(source, {
      snapshot: async (request) => {
        calls.push(request);
        return { id: request.id, ok: true, result: { bundleId: "proof.fixture" } };
      },
    });
    NodeAssert.throws(() => adapter.register({ ...original, workspaceId: "other" }));
    NodeAssert.throws(() => adapter.register({ ...original, runId: "" }));
    const handle = adapter.register(original);
    NodeAssert.deepEqual(await adapter.snapshot(handle), { bundleId: "proof.fixture" });
    NodeAssert.deepEqual(calls, [{ id: 1, command: "snapshot" }]);
    for (const field of ["workspaceId", "accountId", "runId"] as const) {
      const fieldHandle = adapter.register(original);
      source.change({ ...original, [field]: "other" });
      source.change(original);
      await NodeAssert.rejects(adapter.snapshot(fieldHandle));
    }
    NodeAssert.equal(calls.length, 1);
    adapter.close();
    NodeAssert.equal(source.count(), 0);
    NodeAssert.throws(() => adapter.register(original));
  },
);

NodeTest.test(
  "account switch aborts in-flight read and stale responses cannot escape",
  async () => {
    const source = identities();
    let signal: AbortSignal | undefined;
    let finish!: (value: { id: number; ok: boolean; result: string }) => void;
    const adapter = new NativeReadAdapter(source, {
      snapshot: (request, s) => {
        signal = s;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    });
    const handle = adapter.register(original);
    const pending = adapter.snapshot(handle);
    source.change({ ...original, accountId: "account-b" });
    NodeAssert.equal(signal?.aborted, true);
    source.change(original);
    finish({ id: 1, ok: true, result: "stale" });
    await NodeAssert.rejects(pending);
    adapter.close();
  },
);

NodeTest.test("helper errors and mismatched response IDs fail closed", async () => {
  const source = identities();
  const adapter = new NativeReadAdapter(source, {
    snapshot: async (request) => ({ id: request.id + 1, ok: true, result: "bad" }),
  });
  await NodeAssert.rejects(adapter.snapshot(adapter.register(original)));
  adapter.close();
});

NodeTest.test(
  "one synthetic toggle binding reports collisions and unregisters on account change",
  () => {
    const source = identities();
    let callback = () => {};
    let toggles = 0;
    const registered: string[] = [];
    const unregistered: string[] = [];
    const host = {
      register: (key: string, cb: () => void) => {
        registered.push(key);
        callback = cb;
        return true;
      },
      unregister: (key: string) => {
        unregistered.push(key);
      },
    };
    const toggle = new GlobalToggle(
      host,
      "CommandOrControl+Shift+Space",
      source,
      original,
      () => toggles++,
    );
    NodeAssert.equal(toggle.error, null);
    callback();
    source.change(null);
    source.change(original);
    callback();
    toggle.close();
    NodeAssert.equal(toggles, 1);
    NodeAssert.deepEqual(registered, ["CommandOrControl+Shift+Space"]);
    NodeAssert.deepEqual(unregistered, registered);
    NodeAssert.equal(source.count(), 0);
    const collision = new GlobalToggle(
      { register: () => false, unregister: () => NodeAssert.fail("unregistered a failed binding") },
      "collision",
      source,
      original,
      () => {},
    );
    NodeAssert.match(collision.error!, /registration failed/);
    NodeAssert.equal(source.count(), 0);
    const failure = new GlobalToggle(
      {
        register: () => {
          throw new Error("host error");
        },
        unregister: () => NodeAssert.fail(),
      },
      "bad",
      source,
      original,
      () => {},
    );
    NodeAssert.match(failure.error!, /host error/);
    NodeAssert.throws(
      () => new GlobalToggle(host, "bad", source, { ...original, accountId: "other" }, () => {}),
    );
  },
);
