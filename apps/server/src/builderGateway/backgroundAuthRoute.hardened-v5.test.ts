// @effect-diagnostics nodeBuiltinImport:off -- Plain promise boundary; no Effect runtime needed.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  BACKGROUND_AUTH_ROUTE_REFUSED,
  createBackgroundAuthRoute,
  dispatchBuilderAuthRoute,
  parseBuilderCliAuthMint,
  releaseBuilderAuthTarget,
  type BuilderAuthRouteHost,
} from "./backgroundAuthRoute.ts";

const CALLBACK = "http://127.0.0.1:43210/builder/callback/abcDEF_123-xyz";
const OTHER_CALLBACK = "http://127.0.0.1:43211/builder/callback/other";

/** Exactly the fields `buildBuilderCliAuthUrl` writes, so the contract is asserted here, not sourced. */
const cliAuthUrl = (overrides: Readonly<Record<string, string | undefined>> = {}) => {
  const callback = new URL(CALLBACK);
  const url = new URL("/cli-auth", "https://builder.io");
  const fields: Record<string, string | undefined> = {
    response_type: "code",
    host: "agent-native-browser",
    client_id: "Agent-Native Browser",
    redirect_url: callback.href,
    preview_url: callback.origin,
    cli: "true",
    framework: "agent-native",
    ...overrides,
  };
  for (const [name, value] of Object.entries(fields))
    if (value !== undefined) url.searchParams.set(name, value);
  return url.href;
};

const assertRefused = async (run: () => Promise<unknown>) => {
  let caught: unknown;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  NodeAssert.ok(caught instanceof Error, "expected a refusal");
  NodeAssert.equal(caught.message, BACKGROUND_AUTH_ROUTE_REFUSED);
  NodeAssert.equal(caught.message.includes("builder.io"), false);
  NodeAssert.equal(caught.message.includes("callback"), false);
  NodeAssert.equal(caught.message.includes("127.0.0.1"), false);
  NodeAssert.equal(caught.message.includes("p-key"), false);
  return caught as Error;
};

const hostOf = (result: unknown = { status: "opened", targetId: "target-1" }) => {
  const routed: Array<unknown> = [];
  const released: string[] = [];
  const host: BuilderAuthRouteHost = {
    async route(input) {
      routed.push(input);
      if (result instanceof Error) throw result;
      return result;
    },
    async release(targetId) {
      released.push(targetId);
      return { status: "closed" };
    },
  };
  return { host, routed, released };
};

const lease = (...values: Array<boolean | Error>) => {
  let calls = 0;
  return {
    calls: () => calls,
    async assertOwnedLease() {
      const value = values[Math.min(calls, values.length - 1)];
      calls += 1;
      if (value instanceof Error) throw value;
      return value;
    },
  };
};

NodeTest.test(
  "a daily launch takes the unchanged external path without validating or calling the host",
  async () => {
    const { host, routed, released } = hostOf();
    // Deliberately garbage: the daily path must not start consulting this contract at all.
    const result = await dispatchBuilderAuthRoute({
      launch: "absent",
      authUrl: "not a url",
      callbackUrl: "also not a url",
      host,
      assertOwnedLease: async () => {
        throw new Error("must not be consulted");
      },
    });
    NodeAssert.deepEqual(result, { route: "external" });
    NodeAssert.deepEqual(routed, []);
    NodeAssert.deepEqual(released, []);
  },
);

NodeTest.test("a refused launch is terminal and never reaches the host", async () => {
  const { host, routed } = hostOf();
  await assertRefused(() =>
    dispatchBuilderAuthRoute({
      launch: "refused",
      authUrl: cliAuthUrl(),
      callbackUrl: CALLBACK,
      host,
      assertOwnedLease: async () => true,
    }),
  );
  NodeAssert.deepEqual(routed, []);
});

NodeTest.test("the exact minted URL opens one owned background target", async () => {
  const { host, routed, released } = hostOf();
  const owned = lease(true, true);
  const result = await dispatchBuilderAuthRoute({
    launch: "host",
    authUrl: cliAuthUrl(),
    callbackUrl: CALLBACK,
    host,
    assertOwnedLease: owned.assertOwnedLease,
  });
  NodeAssert.deepEqual(result, { route: "host", targetId: "target-1" });
  NodeAssert.equal(owned.calls(), 2);
  NodeAssert.equal(routed.length, 1);
  NodeAssert.deepEqual(routed[0], { authUrl: cliAuthUrl(), callbackUrl: CALLBACK });
  // A successful route stays open; the caller releases it on its own exit path.
  NodeAssert.deepEqual(released, []);
});

NodeTest.test("only this run's mint is accepted", async () => {
  const cases: ReadonlyArray<readonly [string, unknown, unknown]> = [
    [
      "foreign host",
      cliAuthUrl().replace("https://builder.io/cli-auth", "https://builder.example.test/cli-auth"),
      CALLBACK,
    ],
    ["foreign path", cliAuthUrl().replace("/cli-auth", "/cli-auth/callback"), CALLBACK],
    ["http scheme", cliAuthUrl().replace("https://builder.io", "http://builder.io"), CALLBACK],
    [
      "credentials",
      cliAuthUrl().replace("https://builder.io", "https://user:pw@builder.io"),
      CALLBACK,
    ],
    ["fragment", `${cliAuthUrl()}#fragment`, CALLBACK],
    ["extra field", cliAuthUrl({ extra: "1" }), CALLBACK],
    ["missing field", cliAuthUrl({ cli: undefined }), CALLBACK],
    ["foreign framework", cliAuthUrl({ framework: "electron" }), CALLBACK],
    ["foreign client", cliAuthUrl({ client_id: "Other Browser" }), CALLBACK],
    ["old callback", cliAuthUrl(), OTHER_CALLBACK],
    ["callback with state in the query", cliAuthUrl(), `${CALLBACK}?state=abc`],
    ["callback on a hostname", cliAuthUrl(), "http://localhost:43210/builder/callback/abc"],
    ["callback on https", cliAuthUrl(), "https://127.0.0.1:43210/builder/callback/abc"],
    ["callback without a port", cliAuthUrl(), "http://127.0.0.1/builder/callback/abc"],
    ["callback without a nonce", cliAuthUrl(), "http://127.0.0.1:43210/builder/callback/"],
    ["callback with credentials", cliAuthUrl(), "http://u:p@127.0.0.1:43210/builder/callback/abc"],
    ["a URL that is not a string", 42, CALLBACK],
    ["a callback that is not a string", cliAuthUrl(), null],
    ["empty strings", "", ""],
    ["an oversized URL", `https://builder.io/cli-auth?${"a".repeat(5000)}`, CALLBACK],
  ];
  for (const [name, authUrl, callbackUrl] of cases) {
    const { host, routed } = hostOf();
    const owned = lease(true, true);
    await assertRefused(() =>
      dispatchBuilderAuthRoute({
        launch: "host",
        authUrl,
        callbackUrl,
        host,
        assertOwnedLease: owned.assertOwnedLease,
      }),
    );
    NodeAssert.deepEqual(routed, [], `${name}: nothing may open`);
    NodeAssert.equal(
      owned.calls(),
      0,
      `${name}: the lease is not consulted before the mint is valid`,
    );
  }
});

NodeTest.test("a duplicated query field is refused", () => {
  const url = new URL(cliAuthUrl());
  url.searchParams.append("host", "agent-native-browser");
  NodeAssert.throws(
    () => parseBuilderCliAuthMint(url.href, CALLBACK),
    (error: Error) => error.message === BACKGROUND_AUTH_ROUTE_REFUSED,
  );
});

NodeTest.test("a lease the run does not own refuses before anything opens", async () => {
  const { host, routed } = hostOf();
  for (const value of [false, undefined, new Error("lease lost")]) {
    const owned = lease(value as boolean);
    await assertRefused(() =>
      dispatchBuilderAuthRoute({
        launch: "host",
        authUrl: cliAuthUrl(),
        callbackUrl: CALLBACK,
        host,
        assertOwnedLease: owned.assertOwnedLease,
      }),
    );
  }
  NodeAssert.deepEqual(routed, []);
});

NodeTest.test("a lease that moves after the open still releases the exact target", async () => {
  const { host, routed, released } = hostOf();
  await assertRefused(() =>
    dispatchBuilderAuthRoute({
      launch: "host",
      authUrl: cliAuthUrl(),
      callbackUrl: CALLBACK,
      host,
      assertOwnedLease: lease(true, false).assertOwnedLease,
    }),
  );
  NodeAssert.equal(routed.length, 1);
  NodeAssert.deepEqual(released, ["target-1"]);
});

NodeTest.test(
  "a lease check that throws after the open still releases the exact target",
  async () => {
    const { host, released } = hostOf();
    await assertRefused(() =>
      dispatchBuilderAuthRoute({
        launch: "host",
        authUrl: cliAuthUrl(),
        callbackUrl: CALLBACK,
        host,
        assertOwnedLease: lease(true, new Error("channel lost")).assertOwnedLease,
      }),
    );
    NodeAssert.deepEqual(released, ["target-1"]);
  },
);

NodeTest.test("every failed acknowledgement refuses and owns nothing", async () => {
  const results: ReadonlyArray<[string, unknown]> = [
    ["refused", { status: "refused" }],
    ["unavailable", { status: "unavailable" }],
    ["invalid", { status: "invalid" }],
    ["no status", { targetId: "target-1" }],
    ["ok is not opened", { status: "ok", targetId: "target-1" }],
    ["opened without a target", { status: "opened" }],
    ["a non-string target", { status: "opened", targetId: 1 }],
    ["an oversized target", { status: "opened", targetId: "t".repeat(129) }],
    ["a target outside the alphabet", { status: "opened", targetId: "target/1" }],
    ["null", null],
    ["an array", [{ status: "opened", targetId: "target-1" }]],
    ["a transport error", new Error("pipe closed https://builder.io/cli-auth?redirect_url=secret")],
  ];
  for (const [name, result] of results) {
    const { host, released } = hostOf(result);
    const error = await assertRefused(() =>
      dispatchBuilderAuthRoute({
        launch: "host",
        authUrl: cliAuthUrl(),
        callbackUrl: CALLBACK,
        host,
        assertOwnedLease: async () => true,
      }),
    );
    NodeAssert.equal(error.message.includes("pipe closed"), false, `${name}: no upstream detail`);
    NodeAssert.deepEqual(released, [], `${name}: nothing was acknowledged as owned`);
  }
});

NodeTest.test(
  "a run without a desktop host refuses instead of opening a system browser",
  async () => {
    const owned = lease(true, true);
    await assertRefused(() =>
      dispatchBuilderAuthRoute({
        launch: "host",
        authUrl: cliAuthUrl(),
        callbackUrl: CALLBACK,
        host: undefined,
        assertOwnedLease: owned.assertOwnedLease,
      }),
    );
    NodeAssert.equal(owned.calls(), 0);
  },
);

NodeTest.test("the route is one-shot", async () => {
  const { host, routed } = hostOf();
  const route = createBackgroundAuthRoute({
    authUrl: cliAuthUrl(),
    callbackUrl: CALLBACK,
    host,
    assertOwnedLease: async () => true,
  });
  NodeAssert.deepEqual(await route.open(), { targetId: "target-1" });
  await assertRefused(() => route.open());
  NodeAssert.equal(routed.length, 1);
});

NodeTest.test("a failed attempt is terminal too", async () => {
  const { host, routed } = hostOf({ status: "refused" });
  const route = createBackgroundAuthRoute({
    authUrl: cliAuthUrl(),
    callbackUrl: CALLBACK,
    host,
    assertOwnedLease: async () => true,
  });
  await assertRefused(() => route.open());
  await assertRefused(() => route.open());
  NodeAssert.equal(routed.length, 1);
});

NodeTest.test("concurrent open calls cannot open twice", async () => {
  const { host, routed } = hostOf();
  const route = createBackgroundAuthRoute({
    authUrl: cliAuthUrl(),
    callbackUrl: CALLBACK,
    host,
    assertOwnedLease: async () => true,
  });
  const [first, second] = await Promise.allSettled([route.open(), route.open()]);
  NodeAssert.equal(first.status, "fulfilled");
  NodeAssert.equal(second.status, "rejected");
  NodeAssert.equal(routed.length, 1);
});

NodeTest.test("mutating the caller's options after creation cannot redirect the run", async () => {
  const { host, routed } = hostOf();
  const options = {
    authUrl: cliAuthUrl(),
    callbackUrl: CALLBACK,
    host,
    assertOwnedLease: async () => true,
  };
  const route = createBackgroundAuthRoute(options);
  options.authUrl = cliAuthUrl({ framework: "tampered" });
  options.callbackUrl = OTHER_CALLBACK;
  NodeAssert.deepEqual(await route.open(), { targetId: "target-1" });
  NodeAssert.equal(routed.length, 1);
});

NodeTest.test("a getter that changes value cannot redirect the run", async () => {
  const { host, routed } = hostOf();
  let reads = 0;
  const options = {
    get authUrl() {
      reads += 1;
      return reads === 1 ? cliAuthUrl() : "https://builder.example.test/cli-auth";
    },
    callbackUrl: CALLBACK,
    host,
    assertOwnedLease: async () => true,
  };
  const route = createBackgroundAuthRoute(options);
  NodeAssert.deepEqual(await route.open(), { targetId: "target-1" });
  NodeAssert.equal(routed.length, 1);
});

NodeTest.test("releasing an owned target is inert after a broken channel", async () => {
  let calls = 0;
  const host: BuilderAuthRouteHost = {
    async route() {
      return { status: "unavailable" };
    },
    async release() {
      calls += 1;
      throw new Error("pipe closed");
    },
  };
  await releaseBuilderAuthTarget(host, "target-1", new AbortController().signal);
  NodeAssert.equal(calls, 1);
  // Absent host is equally inert: the desktop host also cleans up on its own exit paths.
  await releaseBuilderAuthTarget(undefined, "target-1", new AbortController().signal);
});

NodeTest.test("target release reports failure unless the host confirms closed", async () => {
  const signal = new AbortController().signal;
  for (const host of [
    undefined,
    {
      route: async () => ({ status: "unavailable" }),
      release: async () => {
        throw new Error("private-value");
      },
    },
    {
      route: async () => ({ status: "unavailable" }),
      release: async () => ({ status: "cleanup-failed" }),
    },
  ]) {
    NodeAssert.deepEqual(await releaseBuilderAuthTarget(host, "target-1", signal), {
      status: "cleanup-failed",
    });
  }
  const host = {
    route: async () => ({ status: "unavailable" }),
    release: async () => ({ status: "closed" }),
  };
  NodeAssert.deepEqual(await releaseBuilderAuthTarget(host, "target-1", signal), {
    status: "closed",
  });
});
