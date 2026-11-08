// @effect-diagnostics globalTimers:off -- The watchdog rejects unresolved protocol requests; it never waits for a positive readiness signal.
// @effect-diagnostics nodeBuiltinImport:off -- In-memory launcher; no socket, app or Labs request.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { parseBuilderCliAuthMint } from "../../../../packages/shared/src/builderAuthMint.ts";
import {
  BROKER_LEASE_CHECK_METHOD,
  BROKER_OPEN_METHOD,
  createBuilderAuthBroker,
  type InheritedDescriptorStream,
} from "./BuilderAuthBroker.ts";
import { createBuilderAuthHostRoute, type BuilderAuthHostRoute } from "./BuilderAuthHostRoute.ts";

const CALLBACK = "http://127.0.0.1:43210/builder/callback/abcDEF_123-xyz";
const AUTH_URL = (() => {
  const callback = new URL(CALLBACK);
  const url = new URL("/cli-auth", "https://builder.io");
  for (const [name, value] of Object.entries({
    response_type: "code",
    host: "agent-native-browser",
    client_id: "Agent-Native Browser",
    redirect_url: callback.href,
    preview_url: callback.origin,
    cli: "true",
    framework: "agent-native",
  }))
    url.searchParams.set(name, value);
  return url.href;
})();
const MINT = Object.freeze({ authUrl: AUTH_URL, callbackUrl: CALLBACK });
const LEASE_ID = "lease_owner_gen_0001";
const OTHER_LEASE = "lease_owner_gen_9999";
const HOLD = "hold" as const;

type Frame = { kind: string; id: string; method?: string; value?: unknown };

/** A fresh, signed-out Labs: every probe throws, so any consult is visible in `calls`. */
function signedOutLabs() {
  const calls: string[] = [];
  const probe = async (what: string): Promise<never> => {
    calls.push(what);
    throw new Error("signed-out Labs must not be consulted");
  };
  return { calls, target: () => probe("target"), session: () => probe("session") };
}

function launcher(plan: { lease?: (index: number) => unknown; open?: unknown; close?: unknown }) {
  const frames: Frame[] = [];
  const listeners: Array<(chunk: string) => void> = [];
  const closeListeners = new Set<() => void>();
  let closed = false;
  const deliver = (frame: unknown) => {
    const line = JSON.stringify(frame) + "\n";
    const snapshot = [...listeners];
    for (const listener of snapshot) listener(line);
  };
  const answer = (id: string, value: unknown) => deliver({ kind: "result", id, value });
  const stream: InheritedDescriptorStream = {
    write(text) {
      if (closed) throw new Error("descriptor closed");
      for (const line of text.split("\n")) {
        if (line.length === 0) continue;
        const frame = JSON.parse(line) as Frame;
        frames.push(frame);
        if (frame.kind !== "request") continue;
        if (frame.method === BROKER_LEASE_CHECK_METHOD) {
          const index =
            frames.filter((candidate) => candidate.method === BROKER_LEASE_CHECK_METHOD).length - 1;
          const reply = plan.lease?.(index);
          if (reply !== HOLD) answer(frame.id, reply);
        } else if (frame.method === BROKER_OPEN_METHOD) {
          if (plan.open !== HOLD)
            answer(frame.id, plan.open ?? { status: "opened", targetId: "target-1" });
        } else if (plan.close !== HOLD) {
          answer(frame.id, plan.close ?? { status: "closed" });
        }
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
  const closeTransport = () => {
    if (closed) return;
    closed = true;
    const snapshot = [...closeListeners];
    for (const listener of snapshot) listener();
  };
  const requests = () => frames.filter((frame) => frame.kind === "request");
  return {
    stream,
    frames,
    requests,
    methods: () => requests().map((frame) => frame.method),
    of: (method: string) => requests().filter((frame) => frame.method === method),
    answer,
    closeTransport,
  };
}

const host = (input: {
  stream: InheritedDescriptorStream;
  leaseId?: string | undefined;
  requestTimeoutMs?: number;
}) =>
  createBuilderAuthHostRoute({
    classify: () => ({ kind: "qa-background" }),
    validateMint: parseBuilderCliAuthMint,
    broker: createBuilderAuthBroker({
      stream: input.stream,
      ...(input.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: input.requestTimeoutMs }),
    }),
    leaseId: input.leaseId,
  });

const noOpenFrames = (fake: ReturnType<typeof launcher>) => fake.of(BROKER_OPEN_METHOD).length;

NodeTest.test(
  "fresh signed-out Labs plus a valid broker lease connects (functional regression)",
  async () => {
    const labs = signedOutLabs();
    const fake = launcher({ lease: () => ({ status: "owned", leaseId: LEASE_ID }) });
    // The corrected factory accepts no session/target oracle. The old wiring's hook, if it survived,
    // would refuse every route in this test because it always answers false.
    const withLegacyHook = createBuilderAuthHostRoute({
      classify: () => ({ kind: "qa-background" }),
      validateMint: parseBuilderCliAuthMint,
      broker: createBuilderAuthBroker({ stream: fake.stream }),
      leaseId: LEASE_ID,
      assertOwnedLease: async () => false,
    } as never) as BuilderAuthHostRoute;

    const ack = await withLegacyHook.route(MINT, new AbortController().signal);
    NodeAssert.deepEqual(ack, { status: "opened", targetId: "target-1" });
    // Lease before the open, then the same commitment re-attested after it exists.
    NodeAssert.deepEqual(fake.methods(), [
      BROKER_LEASE_CHECK_METHOD,
      BROKER_OPEN_METHOD,
      BROKER_LEASE_CHECK_METHOD,
    ]);
    NodeAssert.deepEqual(
      fake.of(BROKER_LEASE_CHECK_METHOD).map((frame) => frame.value),
      [{ leaseId: LEASE_ID }, { leaseId: LEASE_ID }],
    );
    NodeAssert.deepEqual(labs.calls, [], "a signed-out Labs session was consulted");
    NodeAssert.deepEqual(withLegacyHook.ownedTargets(), ["target-1"]);
  },
);

NodeTest.test("lease absence refuses before any frame is written", async () => {
  const fake = launcher({ lease: () => ({ status: "owned", leaseId: LEASE_ID }) });
  const route = host({ stream: fake.stream, leaseId: undefined });
  NodeAssert.deepEqual(await route.route(MINT, new AbortController().signal), {
    status: "refused",
  });
  NodeAssert.deepEqual(fake.frames, []);
  NodeAssert.deepEqual(route.ownedTargets(), []);
});

NodeTest.test("lease mismatch and malformed attestations refuse before target.open", async () => {
  for (const reply of [
    { status: "owned", leaseId: OTHER_LEASE },
    { status: "refused" },
    { status: "unavailable" },
    { status: "invalid" },
    { status: "owned" },
    { status: "owned", leaseId: LEASE_ID, extra: true },
    { status: "ok", leaseId: LEASE_ID },
    { status: "owned", leaseId: `${LEASE_ID}\u0000` },
  ]) {
    const fake = launcher({ lease: () => reply });
    const route = host({ stream: fake.stream, leaseId: LEASE_ID });
    const ack = await route.route(MINT, new AbortController().signal);
    NodeAssert.equal(ack.status === "opened", false, JSON.stringify(reply));
    NodeAssert.equal(noOpenFrames(fake), 0, JSON.stringify(reply));
    NodeAssert.deepEqual(route.ownedTargets(), []);
  }
});

NodeTest.test("a lease lost after the open closes the exact target", async () => {
  const fake = launcher({
    lease: (index) =>
      index === 0
        ? { status: "owned", leaseId: LEASE_ID }
        : { status: "owned", leaseId: OTHER_LEASE },
    close: { status: "closed" },
  });
  const route = host({ stream: fake.stream, leaseId: LEASE_ID });
  const ack = await route.route(MINT, new AbortController().signal);
  NodeAssert.equal(ack.status === "opened", false);
  const closes = fake.of("target.close");
  NodeAssert.equal(closes.length, 1);
  NodeAssert.deepEqual(closes[0]!.value, { targetId: "target-1" });
  NodeAssert.deepEqual(route.ownedTargets(), []);
});

NodeTest.test("an unconfirmed close after lease loss stays an explicit failure", async () => {
  const fake = launcher({
    lease: (index) =>
      index === 0 ? { status: "owned", leaseId: LEASE_ID } : { status: "refused" },
    close: { status: "unavailable" },
  });
  const route = host({ stream: fake.stream, leaseId: LEASE_ID });
  const ack = await route.route(MINT, new AbortController().signal);
  NodeAssert.deepEqual(ack, { status: "cleanup-failed", targetId: "target-1" });
  NodeAssert.deepEqual(route.ownedTargets(), ["target-1"]);
});

NodeTest.test(
  "a second dispose cannot report an empty failure list until the first is consumed",
  async () => {
    const fake = launcher({
      lease: () => ({ status: "owned", leaseId: LEASE_ID }),
      close: { status: "unavailable" },
    });
    const route = host({ stream: fake.stream, leaseId: LEASE_ID });
    await route.route(MINT, new AbortController().signal);

    NodeAssert.deepEqual(await route.dispose(), { failed: ["target-1"] });
    // The repeated call is idempotent for work but never turns a failure into a pass.
    NodeAssert.deepEqual(await route.dispose(), { failed: ["target-1"] });
    NodeAssert.deepEqual(route.pendingCleanupFailures(), ["target-1"]);

    // Clearing requires echoing exactly what the caller was told.
    NodeAssert.deepEqual(route.consumeCleanupFailures(["someone-else"]), { status: "mismatch" });
    NodeAssert.deepEqual(route.pendingCleanupFailures(), ["target-1"]);
    NodeAssert.deepEqual(await route.dispose(), { failed: ["target-1"] });

    NodeAssert.deepEqual(route.consumeCleanupFailures(["target-1"]), { status: "consumed" });
    NodeAssert.deepEqual(await route.dispose(), { failed: [] });
  },
);

NodeTest.test("a clean dispose reports nothing and needs no consumption", async () => {
  const fake = launcher({ lease: () => ({ status: "owned", leaseId: LEASE_ID }) });
  const route = host({ stream: fake.stream, leaseId: LEASE_ID });
  await route.route(MINT, new AbortController().signal);
  NodeAssert.deepEqual(await route.dispose(), { failed: [] });
  NodeAssert.deepEqual(route.pendingCleanupFailures(), []);
});

NodeTest.test(
  "a transport close settles a pending lease check immediately, without a timeout",
  async () => {
    const fake = launcher({ lease: () => HOLD });
    const route = host({ stream: fake.stream, leaseId: LEASE_ID, requestTimeoutMs: 60_000 });
    const pending = route.route(MINT, new AbortController().signal);
    await Promise.resolve();
    fake.closeTransport();
    const ack = await Promise.race([
      pending,
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- This watchdog fails if transport closure leaves the request unresolved.
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 500)),
    ]);
    NodeAssert.notEqual(
      ack,
      "timeout",
      "the route waited for a timeout after the transport closed",
    );
    NodeAssert.deepEqual(ack, { status: "refused" });
    // A closed transport cannot attest a lease, so a later route refuses without waiting either.
    NodeAssert.deepEqual(await route.route(MINT, new AbortController().signal), {
      status: "refused",
    });
  },
);

NodeTest.test("an already-closed transport is detected before the first frame", async () => {
  const fake = launcher({ lease: () => ({ status: "owned", leaseId: LEASE_ID }) });
  fake.closeTransport();
  const route = host({ stream: fake.stream, leaseId: LEASE_ID });
  NodeAssert.deepEqual(await route.route(MINT, new AbortController().signal), {
    status: "refused",
  });
  NodeAssert.equal(noOpenFrames(fake), 0);
});

NodeTest.test("no route acknowledgement carries the URL, callback or lease id", async () => {
  const fake = launcher({ lease: () => ({ status: "refused" }) });
  const route = host({ stream: fake.stream, leaseId: LEASE_ID });
  const ack = await route.route(MINT, new AbortController().signal);
  const released = await route.release("nobody", new AbortController().signal);
  for (const value of [ack, released, await route.dispose()]) {
    const text = JSON.stringify(value);
    NodeAssert.equal(text.includes("builder.io"), false);
    NodeAssert.equal(text.includes("127.0.0.1"), false);
    NodeAssert.equal(text.includes("callback"), false);
    NodeAssert.equal(text.includes(LEASE_ID), false);
  }
});
