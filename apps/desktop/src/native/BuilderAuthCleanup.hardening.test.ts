import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { createBuilderAuthBroker, type InheritedDescriptorStream } from "./BuilderAuthBroker.ts";
import { createBuilderAuthHostRoute } from "./BuilderAuthHostRoute.ts";

function pair() {
  const frames: Array<{ kind: string; id: string; method: string }> = [];
  let receive: ((text: string) => void) | undefined;
  let close: (() => void) | undefined;
  const stream: InheritedDescriptorStream = {
    write(text) {
      frames.push(JSON.parse(text));
    },
    subscribe(listener) {
      receive = listener;
      return () => {
        receive = undefined;
      };
    },
    onClose(listener) {
      close = listener;
      return () => {
        close = undefined;
      };
    },
  };
  return {
    stream,
    frames,
    answer(id: string, value: unknown) {
      receive?.(JSON.stringify({ kind: "result", id, value }) + "\n");
    },
    chunk(text: string) {
      receive?.(text);
    },
    disconnect() {
      close?.();
    },
  };
}

NodeTest.test(
  "cancelled opens stay unconfirmed until their own terminal acknowledgement",
  async () => {
    const f = pair(),
      broker = createBuilderAuthBroker({ stream: f.stream });
    const abort = new AbortController();
    const opening = broker.open("https://example.test/owned", abort.signal);
    const id = f.frames[0]!.id;
    abort.abort();
    NodeAssert.equal((await opening).status, "unavailable");
    NodeAssert.equal((await broker.settleCleanup()).length, 1);
    f.answer(id, { status: "refused" });
    NodeAssert.deepEqual(await broker.settleCleanup(), []);
    await broker.dispose();
  },
);

NodeTest.test("a broken transport cannot certify an unanswered open was cleaned up", async () => {
  const f = pair(),
    broker = createBuilderAuthBroker({ stream: f.stream });
  const opening = broker.open("https://example.test/owned", new AbortController().signal);
  f.disconnect();
  NodeAssert.equal((await opening).status, "unavailable");
  NodeAssert.equal((await broker.settleCleanup()).length, 1);
  await broker.dispose();
  NodeAssert.equal(broker.cleanupFailures().length, 1);
});

NodeTest.test(
  "late close acknowledgements settle their own request without breaking the stream",
  async () => {
    const f = pair(),
      broker = createBuilderAuthBroker({ stream: f.stream });
    const abort = new AbortController();
    const closing = broker.close("owned-target", abort.signal),
      id = f.frames[0]!.id;
    abort.abort();
    await closing;
    f.answer(id, { status: "closed" });
    NodeAssert.equal(broker.transportClosed(), false);
    NodeAssert.deepEqual(await broker.settleCleanup(), []);
    const checking = broker.leaseCheck("owned-lease", new AbortController().signal);
    f.answer(f.frames.at(-1)!.id, { status: "owned", leaseId: "owned-lease" });
    NodeAssert.equal((await checking).status, "owned");
    await broker.dispose();
  },
);

NodeTest.test("frame size applies to each frame rather than a coalesced chunk", async () => {
  const f = pair(),
    broker = createBuilderAuthBroker({ stream: f.stream });
  const pending = Array.from({ length: 100 }, () =>
    broker.leaseCheck("owned-lease", new AbortController().signal),
  );
  f.chunk(
    f.frames
      .map((frame) =>
        JSON.stringify({
          kind: "result",
          id: frame.id,
          value: { status: "owned", leaseId: "owned-lease", padding: "x".repeat(800) },
        }),
      )
      .join("\n") + "\n",
  );
  const results = await Promise.all(pending);
  NodeAssert.equal(broker.transportClosed(), false);
  // Extra reply fields are invalid, while the well-framed channel stays available.
  NodeAssert.ok(results.every((result) => result.status === "invalid"));
  await broker.dispose();
});

function host(broker: Parameters<typeof createBuilderAuthHostRoute>[0]["broker"]) {
  return createBuilderAuthHostRoute({
    classify: () => ({ kind: "qa-background" }),
    validateMint: () => ({
      authUrl: "https://example.test/owned",
      callbackUrl: "http://127.0.0.1:1234/owned",
    }),
    leaseId: "owned-lease",
    broker,
  });
}

NodeTest.test("concurrent disposal callers receive the same completed failure report", async () => {
  let finish: ((value: readonly string[]) => void) | undefined;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const route = host({
    open: async () => ({ status: "refused" }),
    close: async () => ({ status: "closed" }),
    leaseCheck: async () => ({ status: "owned", leaseId: "owned-lease" }),
    settleCleanup: () =>
      new Promise((resolve) => {
        finish = resolve;
        entered();
      }),
  });
  const a = route.dispose(),
    b = route.dispose();
  await started;
  finish!(["unconfirmed-target"]);
  NodeAssert.deepEqual(await a, { failed: ["unconfirmed-target"] });
  NodeAssert.deepEqual(await b, await a);
});

NodeTest.test("a throwing cleanup report cannot become an empty success", async () => {
  const route = host({
    open: async () => ({ status: "refused" }),
    close: async () => ({ status: "closed" }),
    leaseCheck: async () => ({ status: "owned", leaseId: "owned-lease" }),
    settleCleanup: async () => {
      throw new Error("private-upstream-message");
    },
  });
  const result = await route.dispose();
  NodeAssert.equal(result.failed.length, 1);
  NodeAssert.ok(!JSON.stringify(result).includes("private-upstream-message"));
  NodeAssert.deepEqual(await route.dispose(), result);
});

NodeTest.test("observing a report cannot erase an unanswered cancellation", async () => {
  const f = pair(),
    broker = createBuilderAuthBroker({ stream: f.stream });
  const abort = new AbortController();
  const opening = broker.open("https://example.test/owned", abort.signal);
  abort.abort();
  await opening;
  const failures = await broker.settleCleanup();
  NodeAssert.equal(failures.length, 1);
  NodeAssert.deepEqual(broker.consumeCleanupFailures(), []);
  NodeAssert.deepEqual(broker.cleanupFailures(), failures);
  await broker.dispose();
});
