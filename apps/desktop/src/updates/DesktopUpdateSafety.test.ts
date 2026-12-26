import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopUpdateSafety from "./DesktopUpdateSafety.ts";

import { createUpdateProof } from "./UpdateProof.ts";

const backend = (port: number) =>
  ({
    id: DesktopBackendPool.BackendInstanceId(String(port)),
    snapshot: Effect.succeed({ ready: true, desiredRunning: true }),
    currentConfig: Effect.succeedSome({ httpBaseUrl: new URL(`http://127.0.0.1:${port}`) }),
  }) as DesktopBackendPool.DesktopBackendInstance;

const safetyLayer = (http: HttpClient.HttpClient, ports = [3773]) =>
  DesktopUpdateSafety.layer.pipe(
    Layer.provide(DesktopBackendPool.layerTest(ports.map(backend))),
    Layer.provide(
      Layer.mock(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {
        getBearerTokenFor: () => Effect.succeed("fixture"),
      }),
    ),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
  );

const capture = Effect.acquireRelease(
  Effect.sync(() =>
    createUpdateProof(new (process.getBuiltinModule("node:events").EventEmitter)(), () => 601),
  ),
  (proof) => Effect.sync(() => proof.dispose()),
).pipe(
  Effect.map(
    ({ updates }) =>
      () =>
        updates
          .events()
          .map((event) =>
            event.event === "pause-response"
              ? [event.outcome, event.status]
              : event.event === "pause-request"
                ? event.method
                : event.event,
          ),
  ),
);

it.effect("releases the first backend at the pause deadline when a second stalls", () => {
  const requests: string[] = [];
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const port = new URL(request.url).port;
      requests.push(`${request.method} ${port}`);
      if (port === "3774") yield* Effect.sleep("40 seconds");
      return HttpClientResponse.fromWeb(request, Response.json({ token: port }));
    }),
  );
  const layer = safetyLayer(http, [3773, 3774]);
  return Effect.gen(function* () {
    const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
    const events = yield* capture;
    const pause = yield* Effect.forkScoped(Effect.scoped(safety.pauseBackends));
    yield* TestClock.adjust("10 seconds");
    const atDeadline = requests.slice();
    yield* TestClock.adjust("40 seconds");
    assert.isFalse(yield* Fiber.join(pause));
    assert.deepEqual(atDeadline, ["POST 3773", "POST 3774", "DELETE 3773"]);
    assert.deepEqual(requests, atDeadline);
    assert.deepEqual(events(), ["POST", ["acquired", 200], "POST", ["timeout", null]]);
  }).pipe(Effect.scoped, Effect.provide(layer));
});

it.effect.each([
  {
    answer: "the same lease",
    reply: () => Response.json({ token: "lease" }),
    confirmed: true,
    outcome: "same" as const,
  },
  {
    answer: "waiting work",
    reply: () => Response.json({ token: null }),
    confirmed: false,
    outcome: "refused" as const,
  },
  {
    answer: "no such route",
    reply: () => new Response(null, { status: 404 }),
    confirmed: true,
    outcome: "unsupported" as const,
  },
  {
    answer: "a server error",
    reply: () => Response.json({ token: "lease" }, { status: 500 }),
    confirmed: false,
    outcome: "error" as const,
  },
])(
  "confirms a held pause when the backend answers with $answer",
  ({ reply, confirmed, outcome }) => {
    const requests: string[] = [];
    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        requests.push(`${request.method} ${request.headers["x-t3-update-token"]}`);
        return HttpClientResponse.fromWeb(
          request,
          request.method === "PUT" ? reply() : Response.json({ token: "lease" }),
        );
      }),
    );
    const layer = safetyLayer(http);
    return Effect.gen(function* () {
      const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
      const events = yield* capture;
      yield* Effect.scoped(
        Effect.gen(function* () {
          assert.isTrue(yield* safety.pauseBackends);
          assert.equal(yield* safety.confirmPause, confirmed);
        }),
      );
      // A released pause is never confirmed again.
      yield* safety.confirmPause;
      assert.deepEqual(requests, ["POST ", "PUT lease", "DELETE lease"]);
      assert.deepEqual(events(), ["POST", ["acquired", 200], "PUT", [outcome, reply().status]]);
    }).pipe(Effect.scoped, Effect.provide(layer));
  },
);

it.effect.each([
  { status: 200, token: null, outcome: "refused" as const },
  { status: 503, token: "lease", outcome: "error" as const },
  { status: 200, token: 123, outcome: "error" as const },
])("blocks a pause with status $status and token $token", ({ status, token, outcome }) => {
  const http = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ token }, { status }))),
  );
  return Effect.gen(function* () {
    const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
    const events = yield* capture;
    assert.isFalse(yield* Effect.scoped(safety.pauseBackends));
    assert.deepEqual(events(), ["POST", [outcome, status]]);
  }).pipe(Effect.scoped, Effect.provide(safetyLayer(http)));
});

it.effect("only times out the unanswered confirmation when another backend refuses", () => {
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const port = new URL(request.url).port;
      if (request.method === "PUT" && port === "3774") return yield* Effect.never;
      return HttpClientResponse.fromWeb(
        request,
        Response.json({ token: request.method === "PUT" ? null : port }),
      );
    }),
  );
  return Effect.gen(function* () {
    const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
    assert.isTrue(yield* safety.pauseBackends);
    const events = yield* capture;
    const check = yield* Effect.forkScoped(safety.confirmPause);
    yield* TestClock.adjust("2 seconds");
    assert.isFalse(yield* Fiber.join(check));
    assert.deepEqual(events().filter(Array.isArray), [
      ["refused", 200],
      ["timeout", null],
    ]);
  }).pipe(Effect.scoped, Effect.provide(safetyLayer(http, [3773, 3774])));
});
