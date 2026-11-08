// @effect-diagnostics nodeBuiltinImport:off -- In-memory descriptor pair; no socket or process.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  BROKER_CLOSE_METHOD,
  BROKER_MAX_FRAME,
  BROKER_OPEN_METHOD,
  createBuilderAuthBroker,
  type InheritedDescriptorStream,
} from "./BuilderAuthBroker.ts";

/** One in-memory inherited descriptor pair. `launcher` is the fake QA-launcher side. */
function pair() {
  const toLauncher: string[] = [];
  const toMain: Array<(chunk: string) => void> = [];
  let unsubscribed = 0;
  const stream: InheritedDescriptorStream = {
    write(text) {
      toLauncher.push(text);
    },
    subscribe(listener) {
      toMain.push(listener);
      return () => {
        unsubscribed += 1;
        const index = toMain.indexOf(listener);
        if (index >= 0) toMain.splice(index, 1);
      };
    },
  };
  const frames = () =>
    toLauncher
      .join("")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const raw = (chunk: string) => {
    for (const listener of Array.from(toMain)) listener(chunk);
  };
  const send = (value: unknown) => raw(JSON.stringify(value) + "\n");
  const requests = () => frames().filter((frame) => frame.kind === "request");
  const lastRequest = () => requests().at(-1) as { id: string; method: string; value: unknown };
  const answer = (id: string, value: unknown) => send({ kind: "result", id, value });
  const cancels = () => frames().filter((frame) => frame.kind === "cancel");
  return {
    stream,
    toLauncher,
    frames,
    requests,
    lastRequest,
    answer,
    cancels,
    raw,
    send,
    unsubscribed: () => unsubscribed,
  };
}

NodeTest.test("a missing descriptor pair is unavailable, never an opener", async () => {
  const broker = createBuilderAuthBroker({ stream: undefined });
  NodeAssert.deepEqual(
    await broker.open("https://builder.io/cli-auth", new AbortController().signal),
    {
      status: "unavailable",
    },
  );
  NodeAssert.deepEqual(await broker.close("target-1", new AbortController().signal), {
    status: "unavailable",
  });
  await broker.dispose();
});

NodeTest.test(
  "an open frames exactly one bounded background request and accepts a strict ack",
  async () => {
    const harness = pair();
    const broker = createBuilderAuthBroker({ stream: harness.stream });
    const pending = broker.open("https://builder.io/cli-auth?x=1", new AbortController().signal);
    const request = harness.lastRequest();
    NodeAssert.equal(request.method, BROKER_OPEN_METHOD);
    NodeAssert.deepEqual(request.value, {
      url: "https://builder.io/cli-auth?x=1",
      background: true,
    });
    harness.answer(request.id, { status: "opened", targetId: "target-1" });
    NodeAssert.deepEqual(await pending, { status: "opened", targetId: "target-1" });
  },
);

NodeTest.test("a close frames the exact target id and reads its own acknowledgement", async () => {
  const harness = pair();
  const broker = createBuilderAuthBroker({ stream: harness.stream });
  const pending = broker.close("target-1", new AbortController().signal);
  const request = harness.lastRequest();
  NodeAssert.equal(request.method, BROKER_CLOSE_METHOD);
  NodeAssert.deepEqual(request.value, { targetId: "target-1" });
  // A close acknowledgement must never be read as an open acknowledgement.
  harness.answer(request.id, { status: "closed" });
  NodeAssert.deepEqual(await pending, { status: "closed" });
  // Nor must a wrong shape be read as closed.
  const second = broker.close("target-1", new AbortController().signal);
  harness.answer(harness.lastRequest().id, { status: "opened", targetId: "target-2" });
  NodeAssert.deepEqual(await second, { status: "cleanup-failed" });
});

NodeTest.test("only an exact opened acknowledgement with a valid id is a target", async () => {
  for (const [name, value, expected] of [
    ["refused", { status: "refused" }, { status: "refused" }],
    ["unavailable", { status: "unavailable" }, { status: "unavailable" }],
    ["invalid", { status: "invalid" }, { status: "invalid" }],
    ["ok", { status: "ok", targetId: "target-1" }, { status: "invalid" }],
    ["opened without id", { status: "opened" }, { status: "invalid" }],
    ["opened with a number", { status: "opened", targetId: 7 }, { status: "invalid" }],
    ["opened with a path", { status: "opened", targetId: "a/b" }, { status: "invalid" }],
    [
      "opened with an oversized id",
      { status: "opened", targetId: "t".repeat(129) },
      { status: "invalid" },
    ],
    ["closed to an open request", { status: "closed" }, { status: "invalid" }],
    ["null", null, { status: "invalid" }],
    ["an array", [], { status: "invalid" }],
    ["a string", "opened", { status: "invalid" }],
  ] as const) {
    const harness = pair();
    const broker = createBuilderAuthBroker({ stream: harness.stream });
    const pending = broker.open("https://builder.io/cli-auth", new AbortController().signal);
    harness.answer(harness.lastRequest().id, value);
    NodeAssert.deepEqual(await pending, expected, name);
  }
});

NodeTest.test(
  "framing follows the stream: split chunks, several frames per chunk, blank lines",
  async () => {
    const harness = pair();
    const broker = createBuilderAuthBroker({ stream: harness.stream });
    const pending = broker.open("https://builder.io/cli-auth", new AbortController().signal);
    const id = harness.lastRequest().id;
    const frame =
      JSON.stringify({ kind: "result", id, value: { status: "opened", targetId: "target-1" } }) +
      "\n";
    harness.raw("\n\n" + frame.slice(0, 12));
    harness.raw(frame.slice(12));
    NodeAssert.deepEqual(await pending, { status: "opened", targetId: "target-1" });
  },
);

NodeTest.test(
  "a garbage or oversized frame settles pending work as unavailable and stops",
  async () => {
    for (const chunk of ["not json\n", "[]\n", "x".repeat(BROKER_MAX_FRAME + 1)]) {
      const harness = pair();
      const broker = createBuilderAuthBroker({ stream: harness.stream });
      const pending = broker.open("https://builder.io/cli-auth", new AbortController().signal);
      harness.send(chunk);
      NodeAssert.deepEqual(await pending, { status: "unavailable" });
      // The adapter does not keep talking to a stream it no longer understands.
      NodeAssert.deepEqual(
        await broker.open("https://builder.io/cli-auth", new AbortController().signal),
        {
          status: "unavailable",
        },
      );
      NodeAssert.equal(harness.requests().length, 1);
    }
  },
);

NodeTest.test("abort and timeout cancel the request and close a late target", async () => {
  for (const how of ["abort", "timeout"] as const) {
    const harness = pair();
    const broker = createBuilderAuthBroker({ stream: harness.stream, requestTimeoutMs: 10 });
    const controller = new AbortController();
    const pending = broker.open("https://builder.io/cli-auth", controller.signal);
    const id = harness.lastRequest().id;
    if (how === "abort") controller.abort();
    NodeAssert.deepEqual(await pending, { status: "unavailable" }, how);
    NodeAssert.deepEqual(
      harness.cancels().map((frame) => frame.reason),
      [how],
    );

    // The launcher answers after the caller gave up: that target must still be closed exactly once.
    harness.answer(requireRequestId(id), { status: "opened", targetId: "late-target" });
    const closeFrames = harness.requests().filter((frame) => frame.method === BROKER_CLOSE_METHOD);
    NodeAssert.equal(closeFrames.length, 1, `${how}: exactly one close frame`);
    NodeAssert.deepEqual(closeFrames[0]!.value, { targetId: "late-target" });
    harness.answer(requireRequestId(closeFrames[0]!.id), { status: "closed" });
    NodeAssert.deepEqual(
      await broker.settleCleanup(),
      [],
      `${how}: the late target was cleaned up`,
    );
    await broker.dispose();
  }
});

NodeTest.test("a late target whose cleanup fails stays an explicit failure", async () => {
  const harness = pair();
  const broker = createBuilderAuthBroker({ stream: harness.stream });
  const controller = new AbortController();
  const pending = broker.open("https://builder.io/cli-auth", controller.signal);
  const id = harness.lastRequest().id;
  controller.abort();
  NodeAssert.deepEqual(await pending, { status: "unavailable" });
  harness.answer(requireRequestId(id), { status: "opened", targetId: "late-target" });
  const closeFrame = harness.requests().find((frame) => frame.method === BROKER_CLOSE_METHOD)!;
  harness.answer(requireRequestId(closeFrame.id), { status: "unavailable" });
  NodeAssert.deepEqual(await broker.settleCleanup(), ["late-target"]);
  // Still reported on a later read: a cleanup failure is not consumed once and forgotten.
  NodeAssert.deepEqual(await broker.settleCleanup(), ["late-target"]);
});

NodeTest.test("a throw from the descriptor write is a closed channel", async () => {
  const stream: InheritedDescriptorStream = {
    write() {
      throw new Error("EPIPE");
    },
    subscribe() {
      return () => undefined;
    },
  };
  const broker = createBuilderAuthBroker({ stream });
  NodeAssert.deepEqual(
    await broker.open("https://builder.io/cli-auth", new AbortController().signal),
    {
      status: "unavailable",
    },
  );
});

NodeTest.test(
  "dispose settles in-flight work as unavailable, unsubscribes and is idempotent",
  async () => {
    const harness = pair();
    const broker = createBuilderAuthBroker({ stream: harness.stream });
    const pending = broker.open("https://builder.io/cli-auth", new AbortController().signal);
    await broker.dispose();
    NodeAssert.deepEqual(await pending, { status: "unavailable" });
    NodeAssert.equal(harness.unsubscribed(), 1);
    await broker.dispose();
    NodeAssert.equal(harness.unsubscribed(), 1);
    NodeAssert.deepEqual(
      await broker.open("https://builder.io/cli-auth", new AbortController().signal),
      {
        status: "unavailable",
      },
    );
  },
);

NodeTest.test("no broker result ever carries the URL it was asked to open", async () => {
  const harness = pair();
  const broker = createBuilderAuthBroker({ stream: harness.stream });
  const url =
    "https://builder.io/cli-auth?redirect_url=http%3A%2F%2F127.0.0.1%3A1%2Fbuilder%2Fcallback%2Fn";
  const pending = broker.open(url, new AbortController().signal);
  harness.answer(harness.lastRequest().id, { status: "unavailable" });
  const result = await pending;
  NodeAssert.equal(JSON.stringify(result).includes("builder.io"), false);
  NodeAssert.equal(JSON.stringify(result).includes("127.0.0.1"), false);
});

NodeTest.test("an uncorrelated opened reply cannot close any target", async () => {
  const harness = pair();
  const broker = createBuilderAuthBroker({ stream: harness.stream, requestTimeoutMs: 10 });
  const pending = broker.open("https://builder.io/cli-auth", new AbortController().signal);
  harness.answer("uncorrelated-request", { status: "opened", targetId: "foreign-target" });
  NodeAssert.equal(
    harness.requests().filter((frame) => frame.method === BROKER_CLOSE_METHOD).length,
    0,
  );
  NodeAssert.deepEqual(await pending, { status: "unavailable" });
  await broker.dispose();
});
NodeTest.test("dispose cancels only its own unresolved open before disconnecting", async () => {
  const harness = pair();
  const broker = createBuilderAuthBroker({ stream: harness.stream });
  const pending = broker.open("https://builder.io/cli-auth", new AbortController().signal);
  const id = harness.lastRequest().id;
  await broker.dispose();
  NodeAssert.deepEqual(await pending, { status: "unavailable" });
  NodeAssert.deepEqual(
    harness.cancels().map((frame) => frame.id),
    [id],
  );
});

function requireRequestId(id: unknown): string {
  if (typeof id !== "string") throw new Error("request id must be a string");
  return id;
}
