import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopUpdateSafety from "./DesktopUpdateSafety.ts";

it.effect("releases the first backend at the pause deadline when a second stalls", () => {
  const requests: string[] = [];
  const backend = (port: number) =>
    ({
      id: DesktopBackendPool.BackendInstanceId(String(port)),
      snapshot: Effect.succeed({ ready: true, desiredRunning: true }),
      currentConfig: Effect.succeedSome({ httpBaseUrl: new URL(`http://127.0.0.1:${port}`) }),
    }) as DesktopBackendPool.DesktopBackendInstance;
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const port = new URL(request.url).port;
      requests.push(`${request.method} ${port}`);
      if (port === "3774") yield* Effect.sleep("40 seconds");
      return HttpClientResponse.fromWeb(request, Response.json({ token: port }));
    }),
  );
  const layer = DesktopUpdateSafety.layer.pipe(
    Layer.provide(DesktopBackendPool.layerTest([backend(3773), backend(3774)])),
    Layer.provide(
      Layer.mock(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {
        getBearerTokenFor: () => Effect.succeed("fixture"),
      }),
    ),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
  );
  return Effect.gen(function* () {
    const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
    const pause = yield* Effect.forkScoped(Effect.scoped(safety.pauseBackends));
    yield* TestClock.adjust("10 seconds");
    const atDeadline = requests.slice();
    yield* TestClock.adjust("40 seconds");
    assert.isFalse(yield* Fiber.join(pause));
    assert.deepEqual(atDeadline, ["POST 3773", "POST 3774", "DELETE 3773"]);
    assert.deepEqual(requests, atDeadline);
  }).pipe(Effect.scoped, Effect.provide(layer));
});

it.effect.each([
  { answer: "the same lease", reply: () => Response.json({ token: "lease" }), confirmed: true },
  { answer: "waiting work", reply: () => Response.json({ token: null }), confirmed: false },
  { answer: "no such route", reply: () => new Response(null, { status: 404 }), confirmed: true },
  { answer: "a server error", reply: () => new Response(null, { status: 500 }), confirmed: false },
])("confirms a held pause when the backend answers with $answer", ({ reply, confirmed }) => {
  const requests: string[] = [];
  const backend = {
    id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
    snapshot: Effect.succeed({ ready: true, desiredRunning: true }),
    currentConfig: Effect.succeedSome({ httpBaseUrl: new URL("http://127.0.0.1:3773") }),
  } as DesktopBackendPool.DesktopBackendInstance;
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      requests.push(`${request.method} ${request.headers["x-t3-update-token"]}`);
      return HttpClientResponse.fromWeb(
        request,
        request.method === "PUT" ? reply() : Response.json({ token: "lease" }),
      );
    }),
  );
  const layer = DesktopUpdateSafety.layer.pipe(
    Layer.provide(DesktopBackendPool.layerTest([backend])),
    Layer.provide(
      Layer.mock(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {
        getBearerTokenFor: () => Effect.succeed("fixture"),
      }),
    ),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
  );
  return Effect.gen(function* () {
    const safety = yield* DesktopUpdateSafety.DesktopUpdateSafety;
    yield* Effect.scoped(
      Effect.gen(function* () {
        assert.isTrue(yield* safety.pauseBackends);
        assert.equal(yield* safety.confirmPause, confirmed);
      }),
    );
    // A released pause is never confirmed again.
    yield* safety.confirmPause;
    assert.deepEqual(requests, ["POST ", "PUT lease", "DELETE lease"]);
  }).pipe(Effect.provide(layer));
});
