import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../test/render";
import { __resetServerAuthBootstrapForTests } from "./environments/primary/auth";
import { getRouter } from "./router";

// The HTTP client keeps the first fetch it sees, so one stand-in serves every test.
const server = vi.hoisted(() => {
  const realFetch = globalThis.fetch;
  const current = { fetch: realFetch };
  globalThis.fetch = (request, init) => current.fetch(request, init);
  return { current, realFetch };
});

const SLOW = /is taking longer than usual to start/;
const SIGN_IN = "Pair with this environment";
const auth = {
  policy: "loopback-browser",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["browser-session-cookie"],
  sessionCookieName: "t3_session",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const signedOut = () => json(200, { authenticated: false, auth });
const signedIn = () =>
  json(200, {
    authenticated: true,
    auth,
    sessionMethod: "browser-session-cookie",
    expiresAt: "2027-04-05T00:00:00.000Z",
  });
const rejected = () =>
  json(401, {
    _tag: "EnvironmentAuthInvalidError",
    code: "auth_invalid",
    reason: "invalid_credential",
    traceId: "trace",
  });
const accepted = () =>
  json(200, {
    authenticated: true,
    scopes: ["orchestration:read"],
    sessionMethod: "browser-session-cookie",
    expiresAt: "2027-04-05T00:00:00.000Z",
  });
const failed = () =>
  json(500, {
    _tag: "EnvironmentInternalError",
    code: "internal_error",
    reason: "internal_error",
    traceId: "trace",
  });

// Loaded with this file, so no test spends its own time importing the pages.
const pages = getRouter(createMemoryHistory());
await Promise.all([
  pages.loadRouteChunk(pages.routesById["/_chat"]),
  pages.loadRouteChunk(pages.routesById["/_chat/"]),
  pages.loadRouteChunk(pages.routesById["/pair"]),
]);

type Reply = readonly [afterMs: number, response: () => Response] | "never" | "refused";

/** Starts the app the way main.tsx does: load the route first, then mount in Strict Mode. */
async function startApp(input: {
  readonly session: (request: number) => Reply;
  readonly exchange?: Reply;
}) {
  await using stack = new AsyncDisposableStack();
  __resetServerAuthBootstrapForTests();
  const calls = { session: 0, exchange: 0 };
  const slowRequest = Promise.withResolvers<void>();
  let now = 0;
  const due: Array<{ readonly at: number; readonly send: () => void }> = [];
  const answer = (reply: Reply, signal?: AbortSignal | null) =>
    new Promise<Response>((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason));
      if (reply === "refused") reject(new TypeError("Failed to fetch"));
      else if (reply !== "never") {
        const send = () => resolve(reply[1]());
        if (reply[0] === 0) return send();
        due.push({ at: now + reply[0], send });
      }
      slowRequest.resolve();
    });
  const wait = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = due.sort((a, b) => a.at - b.at)[0];
      const until = next && next.at <= end ? next.at : end;
      await act(() => vi.advanceTimersByTimeAsync(until - now));
      now = until;
      if (next?.at !== until) return;
      due.shift();
      await act(() => {
        // The router replaces its error page only when Date has moved since its last load.
        vi.setSystemTime(Date.now() + 1);
        next.send();
      });
    }
  };
  server.current.fetch = (request, init) => {
    const url = request instanceof Request ? request.url : String(request);
    if (url.includes("/api/auth/session")) {
      calls.session += 1;
      return answer(input.session(calls.session), init?.signal);
    }
    if (url.includes("/api/auth/browser-session")) {
      calls.exchange += 1;
      return answer(input.exchange ?? "never", init?.signal);
    }
    return server.realFetch(request, init);
  };
  stack.defer(() => {
    server.current.fetch = server.realFetch;
  });
  if (input.exchange) window.history.replaceState(null, "", "#token=one-time");
  stack.defer(() => window.history.replaceState(null, "", window.location.pathname));

  const screen = stack.use(await render(null, { router: false })); // The app brings its own router.
  stack.use(fakeTimers({ shouldAdvanceTime: true }));
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  void router.load().then(() =>
    screen.rerender(
      <StrictMode>
        <RouterProvider router={router} />
      </StrictMode>,
    ),
  );
  // Skipping time any earlier would count the slow answer from the wrong moment.
  await slowRequest.promise;
  const owned = stack.move();
  return {
    screen,
    calls,
    wait,
    router,
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

it("shows why a one-time token was rejected 16 s into the start, and sends it once", async () => {
  await using app = await startApp({
    session: () => [0, signedOut],
    exchange: [16_000, rejected],
  });
  await app.wait(15_100);
  await expect.element(app.screen.getByText(SLOW)).toBeVisible();
  await app.wait(1_500);
  await expect.element(app.screen.getByText(SIGN_IN)).toBeVisible();
  await expect
    .element(app.screen.getByText("Invalid pairing token. Check the token and try again."))
    .toBeVisible();
  expect(app.calls.exchange).toBe(1);
});

it("shows the server error that ended a slow sign-in", async () => {
  await using app = await startApp({
    session: (request) => (request === 2 ? [16_000, failed] : [0, signedOut]),
    exchange: [0, accepted],
  });
  await app.wait(15_100);
  await expect.element(app.screen.getByText(SLOW)).toBeVisible();
  await app.wait(1_500);
  await expect.element(app.screen.getByText(SIGN_IN)).toBeVisible();
  await expect
    .element(app.screen.getByText(/request failed during fetch-session-state \(HTTP 500\)/))
    .toBeVisible();
  expect(app.calls.exchange).toBe(1);
});

it("reaches sign-in when every answer takes 16 s", async () => {
  await using app = await startApp({ session: () => [16_000, signedOut] });
  await app.wait(15_100);
  await expect.element(app.screen.getByText(SLOW)).toBeVisible();
  await app.wait(1_500);
  await expect.element(app.screen.getByText(SIGN_IN)).toBeVisible();
  expect(app.calls.session).toBe(1);
});

it("keeps waiting through a Strict Mode mount while the server says nothing", async () => {
  let up = false;
  await using app = await startApp({ session: () => (up ? [0, signedOut] : "never") });
  await app.wait(15_100);
  await expect.element(app.screen.getByText(SLOW)).toBeVisible();
  for (let second = 16; second < 30; second += 1) {
    await app.wait(1_000);
    expect(app.screen.getByText("Something went wrong.").query()).toBeNull();
  }
  up = true;
  await app.wait(30_000);
  await expect.element(app.screen.getByText(SIGN_IN)).toBeVisible();
});

it("opens on an answer that lands exactly at the 15 s mark", async () => {
  await using app = await startApp({ session: () => [15_000, signedOut] });
  await app.wait(15_000);
  await app.wait(100);
  await expect.element(app.screen.getByText(SIGN_IN)).toBeVisible();
  expect(app.calls.session).toBe(1);
});

it("follows only the last Try again and never resends the one-time token", async () => {
  await using app = await startApp({
    session: (request) => (request === 4 ? [2_000, signedOut] : [40_000, failed]),
    exchange: [0, rejected],
  });
  await app.wait(15_100);
  for (let press = 0; press < 3; press += 1) {
    await app.screen.getByRole("button", { name: "Try again" }).click();
    await app.wait(100);
    await expect.element(app.screen.getByText(SLOW)).toBeVisible();
  }
  expect(app.calls.session).toBe(4);
  await app.wait(60_000);
  await expect
    .element(app.screen.getByText("Invalid pairing token. Check the token and try again."))
    .toBeVisible();
  expect(app.calls.session).toBe(4);
  expect(app.calls.exchange).toBe(1);
});

it("waits for the answer to a token it already sent when Try again is pressed", async () => {
  await using app = await startApp({
    session: () => [0, signedOut],
    exchange: [20_000, rejected],
  });
  await app.wait(15_100);
  await app.screen.getByRole("button", { name: "Try again" }).click();
  await app.wait(1_000);
  await expect.element(app.screen.getByText(SLOW)).toBeVisible();
  await app.wait(5_000);
  await expect
    .element(app.screen.getByText("Invalid pairing token. Check the token and try again."))
    .toBeVisible();
  expect(app.calls.exchange).toBe(1);
});

it("opens by itself when a server that refused connections for a while comes up", async () => {
  let up = false;
  await using app = await startApp({ session: () => (up ? [0, signedOut] : "refused") });
  await app.wait(15_100);
  await app.wait(30_000);
  await expect.element(app.screen.getByText(SLOW)).toBeVisible();
  up = true;
  await app.wait(6_000);
  await expect.element(app.screen.getByText(SIGN_IN)).toBeVisible();
});

it.each([
  ["fast", 200],
  ["slow", 16_000],
])("opens the app itself on a %s signed-in answer", async (_speed, afterMs) => {
  await using app = await startApp({ session: () => [afterMs, signedIn] });
  await app.wait(300);
  await app.wait(15_000);
  expect(app.screen.getByText(SLOW).query() !== null).toBe(afterMs > 15_000);
  await app.wait(1_500);
  await vi.waitFor(() =>
    expect(app.router.state).toMatchObject({
      location: { pathname: "/" },
      matches: [
        { status: "success", context: { authGateState: { status: "authenticated" } } },
        {},
        {},
      ],
    }),
  );
  expect(app.screen.getByText(SLOW).query()).toBeNull();
  expect(app.calls.session).toBe(1);
});
