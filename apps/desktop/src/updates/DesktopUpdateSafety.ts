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
  }
>()("@t3tools/desktop/updates/DesktopUpdateSafety") {}

export const layer = Layer.effect(
  DesktopUpdateSafety,
  Effect.gen(function* () {
    const pool = yield* DesktopBackendPool.DesktopBackendPool;
    const auth = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
    const http = yield* HttpClient.HttpClient;
    return DesktopUpdateSafety.of({
      pauseBackends: Effect.gen(function* () {
        for (const instance of yield* pool.list) {
          const snapshot = yield* instance.snapshot;
          if (!snapshot.desiredRunning && Option.isNone(snapshot.activePid)) continue;
          if (!snapshot.ready) return false;
          const config = yield* instance.currentConfig;
          if (Option.isNone(config)) return false;
          const url = new URL(DESKTOP_UPDATE_IDLE_PATH, config.value.httpBaseUrl).href;
          const token = yield* auth.getBearerTokenFor(instance);
          const request = (method: "POST" | "DELETE", lease = "") =>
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
                : request("DELETE", result.token).pipe(
                    Effect.timeoutOption(Duration.seconds(2)),
                    Effect.ignore,
                  ),
            // Let the deadline cancel a stalled POST and release earlier leases. The server
            // expires any pause whose response never reached us.
            { interruptible: true },
          );
          if (result.token === null) return false;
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
