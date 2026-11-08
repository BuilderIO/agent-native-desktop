import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  BROKER_CLOSE_METHOD,
  BROKER_LEASE_CHECK_METHOD,
  BROKER_OPEN_METHOD,
  createBuilderAuthBroker,
  type InheritedDescriptorStream,
} from "./BuilderAuthBroker.ts";

type Frame = { kind: string; id: string; method?: string; value?: unknown; reason?: string };

function pair() {
  const frames: Frame[] = [];
  const listeners: Array<(chunk: string) => void> = [];
  const closeListeners = new Set<() => void>();
  let closed = false;
  const stream: InheritedDescriptorStream = {
    write(text) {
      if (closed) throw new Error("descriptor closed");
      for (const line of text.split("\n")) {
        if (line.length === 0) continue;
        frames.push(JSON.parse(line) as Frame);
      }
    },
    subscribe(listener) {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    onClose(listener) {
      closeListeners.add(listener);
      if (closed) listener();
      return () => closeListeners.delete(listener);
    },
    isClosed() {
      return closed;
    },
  };
  const deliver = (line: string) => {
    const snapshot = [...listeners];
    for (const listener of snapshot) listener(line);
  };
  const answer = (id: string, value: unknown) =>
    deliver(JSON.stringify({ kind: "result", id, value }) + "\n");
  const closeTransport = () => {
    if (closed) return;
    closed = true;
    const snapshot = [...closeListeners];
    for (const listener of snapshot) listener();
  };
  const requests = (method: string) => frames.filter((frame) => frame.method === method);
  return { stream, frames, requests, answer, deliver, closeTransport, closeListeners };
}

NodeTest.test(
  "lease.check sends the committed id and accepts only the exact owned reply",
  async () => {
    const fake = pair();
    const broker = createBuilderAuthBroker({ stream: fake.stream });
    const pending = broker.leaseCheck("lease_owner_gen_0001", new AbortController().signal);
    const frame = fake.requests(BROKER_LEASE_CHECK_METHOD)[0]!;
    NodeAssert.deepEqual(frame.value, { leaseId: "lease_owner_gen_0001" });
    fake.answer(frame.id, { status: "owned", leaseId: "lease_owner_gen_0001" });
    NodeAssert.deepEqual(await pending, { status: "owned", leaseId: "lease_owner_gen_0001" });

    for (const [reply, expected] of [
      [{ status: "owned", leaseId: "lease_owner_gen_9999" }, { status: "refused" }],
      [{ status: "owned" }, { status: "invalid" }],
      [{ status: "owned", leaseId: "lease_owner_gen_0001", extra: true }, { status: "invalid" }],
      [{ status: "ok", leaseId: "lease_owner_gen_0001" }, { status: "invalid" }],
      [{ status: "refused" }, { status: "refused" }],
      [{ status: "unavailable" }, { status: "unavailable" }],
      [null, { status: "invalid" }],
    ] as const) {
      const check = broker.leaseCheck("lease_owner_gen_0001", new AbortController().signal);
      fake.answer(fake.requests(BROKER_LEASE_CHECK_METHOD).at(-1)!.id, reply);
      NodeAssert.deepEqual(await check, expected);
    }
  },
);

NodeTest.test(
  "a transport close settles pending requests at once and is never reused",
  async () => {
    const fake = pair();
    const broker = createBuilderAuthBroker({ stream: fake.stream, requestTimeoutMs: 60_000 });
    const lease = broker.leaseCheck("lease_owner_gen_0001", new AbortController().signal);
    const open = broker.open("https://example.test/x", new AbortController().signal);
    NodeAssert.equal(fake.requests(BROKER_LEASE_CHECK_METHOD).length, 1);
    fake.closeTransport();
    NodeAssert.deepEqual(await lease, { status: "unavailable" });
    NodeAssert.deepEqual(await open, { status: "unavailable" });
    NodeAssert.equal(broker.transportClosed(), true);
    // No new frame and no wait on a dead transport.
    const after = broker.leaseCheck("lease_owner_gen_0001", new AbortController().signal);
    NodeAssert.equal(fake.frames.length, 2);
    NodeAssert.deepEqual(await after, { status: "unavailable" });
    NodeAssert.equal(broker.transportClosed(), true);
  },
);

NodeTest.test("an already-closed transport is detected before the first write", async () => {
  const fake = pair();
  fake.closeTransport();
  const broker = createBuilderAuthBroker({ stream: fake.stream });
  NodeAssert.deepEqual(
    await broker.leaseCheck("lease_owner_gen_0001", new AbortController().signal),
    {
      status: "unavailable",
    },
  );
  NodeAssert.deepEqual(fake.frames, []);
  NodeAssert.equal(broker.transportClosed(), true);
});

NodeTest.test("a reply for an id this adapter never issued breaks the transport", async () => {
  const fake = pair();
  const broker = createBuilderAuthBroker({ stream: fake.stream });
  const open = broker.open("https://example.test/x", new AbortController().signal);
  fake.deliver(
    JSON.stringify({
      kind: "result",
      id: "not-ours",
      value: { status: "opened", targetId: "evil" },
    }) + "\n",
  );
  NodeAssert.equal(broker.transportClosed(), true);
  NodeAssert.deepEqual(await open, { status: "unavailable" });
  // Nothing was closed: a foreign id is never treated as our target.
  NodeAssert.deepEqual(fake.requests(BROKER_CLOSE_METHOD), []);
  const obligations = await broker.settleCleanup();
  NodeAssert.equal(obligations.length, 1);
  NodeAssert.match(obligations[0]!, /^unconfirmed-open-/);
  NodeAssert.equal(obligations.includes("evil"), false);
  await broker.dispose();
  NodeAssert.deepEqual(await broker.settleCleanup(), obligations);
});

NodeTest.test("a late target for our own cancelled open is closed exactly once", async () => {
  const fake = pair();
  const broker = createBuilderAuthBroker({ stream: fake.stream });
  const controller = new AbortController();
  const open = broker.open("https://example.test/x", controller.signal);
  const openId = fake.requests(BROKER_OPEN_METHOD)[0]!.id;
  controller.abort();
  NodeAssert.deepEqual(await open, { status: "unavailable" });
  // The launcher answers the cancelled request anyway: the adapter closes exactly that target.
  fake.answer(openId, { status: "opened", targetId: "late-target" });
  const closes = fake.requests(BROKER_CLOSE_METHOD);
  NodeAssert.equal(closes.length, 1);
  NodeAssert.deepEqual(closes[0]!.value, { targetId: "late-target" });
  fake.answer(closes[0]!.id, { status: "closed" });
  NodeAssert.deepEqual(await broker.settleCleanup(), []);
});

NodeTest.test("cleanup failures are persistent until explicitly consumed", async () => {
  const fake = pair();
  const broker = createBuilderAuthBroker({ stream: fake.stream });
  const controller = new AbortController();
  const open = broker.open("https://example.test/x", controller.signal);
  const openId = fake.requests(BROKER_OPEN_METHOD)[0]!.id;
  controller.abort();
  await open;
  fake.answer(openId, { status: "opened", targetId: "late-target" });
  const close = fake.requests(BROKER_CLOSE_METHOD)[0]!;
  fake.answer(close.id, { status: "unavailable" });
  NodeAssert.deepEqual(await broker.settleCleanup(), ["late-target"]);
  // Reading does not clear.
  NodeAssert.deepEqual(broker.cleanupFailures(), ["late-target"]);
  NodeAssert.deepEqual(await broker.settleCleanup(), ["late-target"]);
  NodeAssert.deepEqual(broker.consumeCleanupFailures(), ["late-target"]);
  NodeAssert.deepEqual(broker.cleanupFailures(), []);
  NodeAssert.deepEqual(await broker.settleCleanup(), []);
});

NodeTest.test("dispose cancels in-flight opens and settles everything once", async () => {
  const fake = pair();
  const broker = createBuilderAuthBroker({ stream: fake.stream });
  const open = broker.open("https://example.test/x", new AbortController().signal);
  await broker.dispose();
  NodeAssert.deepEqual(await open, { status: "unavailable" });
  NodeAssert.equal(fake.frames.filter((frame) => frame.kind === "cancel").length, 1);
  await broker.dispose();
  NodeAssert.equal(fake.frames.filter((frame) => frame.kind === "cancel").length, 1);
  NodeAssert.deepEqual(await broker.open("https://example.test/y", new AbortController().signal), {
    status: "unavailable",
  });
});
