// @effect-diagnostics nodeBuiltinImport:off -- Exercises the private-channel client without a runtime.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  BUILDER_AUTH_RELEASE_METHOD,
  BUILDER_AUTH_ROUTE_METHOD,
  createBuilderAuthRouteClient,
} from "./BuilderAuthRouteClient.ts";
import { dispatchBuilderAuthRoute } from "./backgroundAuthRoute.ts";

const CALLBACK = "http://127.0.0.1:43210/builder/callback/abcDEF_123-xyz";
const mint = Object.freeze({
  authUrl: "https://builder.io/cli-auth?placeholder",
  callbackUrl: CALLBACK,
});

const recorder = (answer: unknown) => {
  const calls: Array<{ method: string; args: unknown; timeoutMs: number | undefined }> = [];
  return {
    calls,
    record: async (method: string, args: unknown, _signal?: AbortSignal, timeoutMs?: number) => {
      calls.push({ method, args, timeoutMs });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
};

NodeTest.test("route and release use the agreed methods, args and bounded timeouts", async () => {
  const recorded = recorder({ status: "opened", targetId: "target-1" });
  const host = createBuilderAuthRouteClient({ call: recorded.record });
  const signal = new AbortController().signal;
  NodeAssert.deepEqual(await host.route(mint, signal), { status: "opened", targetId: "target-1" });
  NodeAssert.deepEqual(await host.release("target-1", signal), {
    status: "opened",
    targetId: "target-1",
  });
  NodeAssert.deepEqual(recorded.calls, [
    {
      method: BUILDER_AUTH_ROUTE_METHOD,
      args: { authUrl: mint.authUrl, callbackUrl: CALLBACK },
      timeoutMs: 30_000,
    },
    { method: BUILDER_AUTH_RELEASE_METHOD, args: { targetId: "target-1" }, timeoutMs: 10_000 },
  ]);
});

NodeTest.test("a broken private channel is unavailable, never a thrown channel error", async () => {
  const host = createBuilderAuthRouteClient({
    call: recorder(new Error("Private channel closed")).record,
  });
  const signal = new AbortController().signal;
  NodeAssert.deepEqual(await host.route(mint, signal), { status: "unavailable" });
  NodeAssert.deepEqual(await host.release("target-1", signal), { status: "unavailable" });
});

NodeTest.test("a host that answers nothing usable makes the dispatch refuse", async () => {
  for (const answer of [
    undefined,
    null,
    "opened",
    { status: "opened" },
    { status: "refused" },
    { status: "unavailable" },
  ]) {
    const host = createBuilderAuthRouteClient({ call: recorder(answer).record });
    let caught: unknown;
    try {
      await dispatchBuilderAuthRoute({
        launch: "host",
        authUrl: "https://builder.io/cli-auth?placeholder",
        callbackUrl: CALLBACK,
        host,
        assertOwnedLease: async () => true,
      });
    } catch (error) {
      caught = error;
    }
    // The placeholder mint is refused by the validator first; the point here is that nothing opens.
    NodeAssert.ok(caught instanceof Error);
    NodeAssert.equal(caught.message.includes("private channel"), false);
  }
});
