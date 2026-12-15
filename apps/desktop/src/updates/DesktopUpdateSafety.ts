import { DESKTOP_UPDATE_IDLE_PATH, DesktopUpdateIdleResult } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { HttpClient, HttpClientRequest } from "effect/http";

import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";

export class DesktopUpdateSafety extends Context.Service<
  DesktopUpdateSafety,
  {
    readonly pauseBackends: Effect.Effect<boolean, never, Scope.Scope>;
    /** False if any backend's pause lapsed or new work is waiting on it. */
    readonly confirmPause: Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/updates/DesktopUpdateSafety") {}

export const layer = Layer.effect(
  DesktopUpdateSafety,
  Effect.gen(function* () {
    const pool = yield* DesktopBackendPool.DesktopBackendPool;
    const auth = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
    const http = yield* HttpClient.HttpClient;
    const leases = new Map<string, (method: "PUT") => ReturnType<typeof http.execute>>();
    return DesktopUpdateSafety.of({
      confirmPause: Effect.suspend(() =>
        Effect.forEach(
          [...leases],
          ([token, request]) =>
            request("PUT").pipe(
              Effect.flatMap((response) =>
                // A backend without confirmation keeps the answer it gave when it paused.
                response.status === 404 || response.status === 405
                  ? Effect.succeed(true)
                  : response.json.pipe(
                      Effect.flatMap(Schema.decodeUnknownEffect(DesktopUpdateIdleResult)),
                      Effect.map((result) => result.token === token),
                    ),
              ),
            ),
          { concurrency: "unbounded" },
        ),
      ).pipe(
        Effect.map((confirmed) => confirmed.every(Boolean)),
        Effect.timeoutOption(Duration.seconds(2)),
        Effect.map(Option.getOrElse(() => false)),
        Effect.orElseSucceed(() => false),
      ),
      pauseBackends: Effect.gen(function* () {
        for (const instance of yield* pool.list) {
          const snapshot = yield* instance.snapshot;
          if (!snapshot.desiredRunning && Option.isNone(snapshot.activePid)) continue;
          if (!snapshot.ready) return false;
          const config = yield* instance.currentConfig;
          if (Option.isNone(config)) return false;
          const url = new URL(DESKTOP_UPDATE_IDLE_PATH, config.value.httpBaseUrl).href;
          const token = yield* auth.getBearerTokenFor(instance);
          const request = (method: "POST" | "PUT" | "DELETE", lease = "") =>
            http.execute(
              HttpClientRequest.make(method)(url).pipe(
                HttpClientRequest.bearerToken(token),
                HttpClientRequest.setHeader("x-t3-update-token", lease),
              ),
            );
          // Release every acquired pause if another backend is busy or installation fails.
          const result = yield* Effect.acquireRelease(
            request("POST").pipe(
              Effect.flatMap((response) => response.json),
              Effect.flatMap(Schema.decodeUnknownEffect(DesktopUpdateIdleResult)),
            ),
            (result) =>
              result.token === null
                ? Effect.void
                : Effect.sync(() => leases.delete(result.token!)).pipe(
                    Effect.andThen(request("DELETE", result.token)),
                    Effect.timeoutOption(Duration.seconds(2)),
                    Effect.ignore,
                  ),
            // Let the deadline cancel a stalled POST and release earlier leases. The server
            // expires any pause whose response never reached us.
            { interruptible: true },
          );
          const { token: held } = result;
          if (held === null) return false;
          leases.set(held, (method) => request(method, held));
        }
        return true;
      }).pipe(
        Effect.timeoutOption(Duration.seconds(10)),
        Effect.map(Option.getOrElse(() => false)),
        Effect.orElseSucceed(() => false),
      ),
    });
  }),
);
