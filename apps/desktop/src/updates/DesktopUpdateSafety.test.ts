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
