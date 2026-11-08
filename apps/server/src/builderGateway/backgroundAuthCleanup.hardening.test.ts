import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { createBackgroundAuthRoute, dispatchBuilderAuthRoute } from "./backgroundAuthRoute.ts";

function mint() {
  const callbackUrl = "http://127.0.0.1:43210/builder/callback/owned-run";
  const url = new URL("https://builder.io/cli-auth");
  for (const [key, value] of Object.entries({
    response_type: "code",
    host: "agent-native-browser",
    client_id: "Agent-Native Browser",
    redirect_url: callbackUrl,
    preview_url: "http://127.0.0.1:43210",
    cli: "true",
    framework: "agent-native",
  }))
    url.searchParams.set(key, value);
  return { authUrl: url.href, callbackUrl };
}

NodeTest.test("an aborted caller does not suppress exact-target cleanup", async () => {
  const abort = new AbortController();
  let checks = 0,
    releases = 0;
  const route = createBackgroundAuthRoute({
    ...mint(),
    signal: abort.signal,
    assertOwnedLease: async () => ++checks === 1,
    host: {
      route: async () => {
        abort.abort();
        return { status: "opened", targetId: "owned-target" };
      },
      release: async (id, signal) => {
        releases++;
        NodeAssert.equal(id, "owned-target");
        NodeAssert.equal(signal.aborted, false);
        return { status: "closed" };
      },
    },
  });
  await NodeAssert.rejects(route.open());
  NodeAssert.equal(releases, 1);
});

NodeTest.test("an unconfirmed server cleanup has a distinct fixed failure code", async () => {
  let checks = 0;
  const route = createBackgroundAuthRoute({
    ...mint(),
    assertOwnedLease: async () => ++checks === 1,
    host: {
      route: async () => ({ status: "opened", targetId: "owned-target" }),
      release: async () => ({ status: "unavailable" }),
    },
  });
  await NodeAssert.rejects(route.open(), { message: "QA_BACKGROUND_AUTH_CLEANUP_FAILED" });
});

NodeTest.test("a malformed launch classification cannot use the host path", async () => {
  let opens = 0;
  await NodeAssert.rejects(
    dispatchBuilderAuthRoute({
      ...mint(),
      launch: "unrecognized" as "host",
      assertOwnedLease: async () => true,
      host: {
        route: async () => {
          opens++;
          return { status: "opened", targetId: "owned-target" };
        },
        release: async () => ({ status: "closed" }),
      },
    }),
  );
  NodeAssert.equal(opens, 0);
});
