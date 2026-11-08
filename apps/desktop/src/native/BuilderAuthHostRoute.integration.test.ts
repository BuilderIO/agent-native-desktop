// @effect-diagnostics nodeBuiltinImport:off -- Composes the new modules over an in-memory descriptor pair.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { parseBuilderCliAuthMint } from "../../../server/src/builderGateway/backgroundAuthRoute.ts";
import {
  BROKER_CLOSE_METHOD,
  BROKER_LEASE_CHECK_METHOD,
  BROKER_OPEN_METHOD,
  createBuilderAuthBroker,
  type InheritedDescriptorStream,
} from "./BuilderAuthBroker.ts";
import { createBuilderAuthHostRoute } from "./BuilderAuthHostRoute.ts";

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
const LEASE_ID = "lease_owner_gen_0001";
const MINT = Object.freeze({ authUrl: AUTH_URL, callbackUrl: CALLBACK });

type Frame = { kind: string; id: string; method?: string; value?: unknown; reason?: string };
const HOLD = "hold" as const;

/**
 * An in-memory QA launcher. `onRequest` answers each request synchronously (or returns HOLD so the
 * test can answer later); every frame it received is recorded.
 */
function launcher(onRequest: (frame: Frame, index: number) => unknown | typeof HOLD) {
  const toLauncher: string[] = [];
  const listeners: Array<(chunk: string) => void> = [];
  const received: Frame[] = [];
  const deliver = (frame: unknown) => {
    const line = JSON.stringify(frame) + "\n";
    for (const listener of Array.from(listeners)) listener(line);
  };
  const answer = (id: string, value: unknown) => deliver({ kind: "result", id, value });
  const stream: InheritedDescriptorStream = {
    write(text) {
      toLauncher.push(text);
      for (const line of text.split("\n")) {
        if (line.length === 0) continue;
        const frame = JSON.parse(line) as Frame;
        if (frame.kind !== "request") continue;
        if (frame.method === BROKER_LEASE_CHECK_METHOD) {
          answer(frame.id, { status: "owned", leaseId: LEASE_ID });
          continue;
        }
        received.push(frame);
        const reply = onRequest(frame, received.length - 1);
        if (reply !== HOLD) answer(frame.id, reply);
      }
    },
    subscribe(listener) {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
  };
  const requests = (method: string) => received.filter((frame) => frame.method === method);
  return { stream, received, answer, requests, frames: () => toLauncher };
}

const compose = (input: {
  readonly launcherStream: InheritedDescriptorStream | undefined;
  readonly lease: () => Promise<boolean>;
  readonly classify?: () => { readonly kind: "product" } | { readonly kind: "qa-background" };
}) => {
  const broker = createBuilderAuthBroker({ stream: input.launcherStream });
  return createBuilderAuthHostRoute({
    classify: input.classify ?? (() => ({ kind: "qa-background" as const })),
    validateMint: parseBuilderCliAuthMint,
    leaseId: LEASE_ID,
    broker: {
      ...broker,
      async leaseCheck(leaseId, signal) {
        if (!(await input.lease())) return { status: "refused" };
        return broker.leaseCheck(leaseId, signal);
      },
    },
  });
};

NodeTest.test(
  "dispatcher and broker compose: one open frame, one owned target, one close frame",
  async () => {
    const host = launcher((frame) =>
      frame.method === BROKER_OPEN_METHOD
        ? { status: "opened", targetId: "target-1" }
        : { status: "closed" },
    );
    const route = compose({ launcherStream: host.stream, lease: async () => true });
    NodeAssert.deepEqual(await route.route(MINT, new AbortController().signal), {
      status: "opened",
      targetId: "target-1",
    });
    NodeAssert.deepEqual(
      host.requests(BROKER_OPEN_METHOD).map((frame) => frame.value),
      [{ url: AUTH_URL, background: true }],
    );
    NodeAssert.deepEqual(route.ownedTargets(), ["target-1"]);

    NodeAssert.deepEqual(await route.release("target-1", new AbortController().signal), {
      status: "closed",
    });
    NodeAssert.deepEqual(
      host.requests(BROKER_CLOSE_METHOD).map((frame) => frame.value),
      [{ targetId: "target-1" }],
    );
    NodeAssert.deepEqual(route.ownedTargets(), []);
  },
);

NodeTest.test(
  "a lease loss closes through the broker, and a failed close survives dispose",
  async () => {
    let closes = 0;
    const host = launcher((frame) => {
      if (frame.method === BROKER_OPEN_METHOD) return { status: "opened", targetId: "target-1" };
      closes += 1;
      // The lease-loss close and the explicit release are both unconfirmed; only dispose recovers.
      return closes <= 2 ? { status: "unavailable" } : { status: "closed" };
    });
    let checks = 0;
    const route = compose({ launcherStream: host.stream, lease: async () => (checks += 1) === 1 });
    const ack = await route.route(MINT, new AbortController().signal);
    NodeAssert.equal(ack.status === "opened", false);
    NodeAssert.deepEqual(route.ownedTargets(), ["target-1"]);
    NodeAssert.deepEqual(await route.release("target-1", new AbortController().signal), {
      status: "cleanup-failed",
      targetId: "target-1",
    });
    // Still owned: a failed close is an explicit failure, never a "closed" claim.
    NodeAssert.deepEqual(route.ownedTargets(), ["target-1"]);
    NodeAssert.deepEqual(await route.dispose(), { failed: [] });
    NodeAssert.deepEqual(route.ownedTargets(), []);
  },
);

NodeTest.test(
  "an aborted open leaves no owned target, and the late target is closed exactly once",
  async () => {
    let signalOpenRequest: (() => void) | undefined;
    const openRequested = new Promise<void>((resolve) => {
      signalOpenRequest = resolve;
    });
    const host = launcher((frame) => {
      if (frame.method === BROKER_OPEN_METHOD) {
        signalOpenRequest!();
        return HOLD;
      }
      return { status: "closed" };
    });
    const route = compose({ launcherStream: host.stream, lease: async () => true });
    const controller = new AbortController();
    const pending = route.route(MINT, controller.signal);
    await openRequested;
    const openFrame = host.requests(BROKER_OPEN_METHOD)[0]!;
    controller.abort();
    NodeAssert.deepEqual(await pending, { status: "unavailable" });
    NodeAssert.deepEqual(route.ownedTargets(), []);

    host.answer(openFrame.id, { status: "opened", targetId: "late-target" });
    const closeFrames = host.requests(BROKER_CLOSE_METHOD);
    NodeAssert.equal(closeFrames.length, 1);
    NodeAssert.deepEqual(closeFrames[0]!.value, { targetId: "late-target" });
    // The adapter answered the close synchronously, so dispose has nothing unresolved to report.
    NodeAssert.deepEqual(await route.dispose(), { failed: [] });
  },
);

NodeTest.test("a product launch never writes to the QA descriptor pair", async () => {
  const host = launcher(() => ({ status: "opened", targetId: "target-1" }));
  const route = compose({
    launcherStream: host.stream,
    lease: async () => true,
    classify: () => ({ kind: "product" }),
  });
  NodeAssert.deepEqual(await route.route(MINT, new AbortController().signal), {
    status: "refused",
  });
  NodeAssert.deepEqual(host.frames(), []);
  NodeAssert.deepEqual(await route.dispose(), { failed: [] });
});
NodeTest.test(
  "the descriptor protocol refuses a mismatched lease reply before any open",
  async () => {
    const frames: Frame[] = [];
    const listeners: Array<(chunk: string) => void> = [];
    const stream: InheritedDescriptorStream = {
      write(text) {
        for (const line of text.split("\n").filter(Boolean)) {
          const frame = JSON.parse(line) as Frame;
          frames.push(frame);
          const reply =
            JSON.stringify({
              kind: "result",
              id: frame.id,
              value: { status: "owned", leaseId: "lease_owner_gen_9999" },
            }) + "\n";
          for (const listener of Array.from(listeners)) listener(reply);
        }
      },
      subscribe(listener) {
        listeners.push(listener);
        return () => {
          listeners.splice(listeners.indexOf(listener), 1);
        };
      },
    };
    const host = compose({ launcherStream: stream, lease: async () => true });
    NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
      status: "refused",
    });
    NodeAssert.deepEqual(
      frames.map((frame) => frame.method),
      [BROKER_LEASE_CHECK_METHOD],
    );
    NodeAssert.deepEqual(host.ownedTargets(), []);
    NodeAssert.deepEqual(await host.dispose(), { failed: [] });
  },
);
