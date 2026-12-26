import {
  DESKTOP_UPDATE_IDLE_PATH,
  DesktopUpdateIdleResult,
} from "@t3tools/contracts/desktopBootstrap";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import { reportRequest, type ResponseReporter } from "./UpdateProof.ts";

// The deadline belongs to the whole operation. Only requests still outstanding at
// that deadline timed out. A decoded null lease is an explicit refusal.
function withDeadline<E, R>(
  method: "POST" | "PUT",
  seconds: number,
  run: (begin: () => ResponseReporter) => Effect.Effect<boolean, E, R>,
) {
  return Effect.suspend(() => {
    const pending = new Set<ResponseReporter>();
    const begin = (): ResponseReporter => {
      const report = reportRequest(method);
      if (!report) return () => {};
      pending.add(report);
      return (outcome, status) => {
        if (pending.delete(report)) report(outcome, status);
      };
    };
    const finish = (outcome: "timeout" | "error") => {
      for (const report of pending) report(outcome);
      pending.clear();
    };
    return run(begin).pipe(
      Effect.timeoutOption(Duration.seconds(seconds)),
      Effect.map(
        Option.getOrElse(() => {
          finish("timeout");
          return false;
        }),
      ),
      Effect.orElseSucceed(() => false),
      Effect.ensuring(Effect.sync(() => finish("error"))),
    );
  });
}

function readPause(
  response: HttpClientResponse.HttpClientResponse,
  report: ResponseReporter,
  held?: string,
) {
  return HttpClientResponse.filterStatusOk(response).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(DesktopUpdateIdleResult)),
    Effect.tapError(() => Effect.sync(() => report("error", response.status))),
    Effect.map(({ token }) => {
      if (token === null) report("refused", response.status);
      else if (held === undefined) report("acquired", response.status);
      else report(token === held ? "same" : "changed", response.status);
      return token;
    }),
  );
}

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
      confirmPause: withDeadline("PUT", 2, (begin) =>
        Effect.forEach(
          [...leases],
          ([token, request]) =>
            Effect.gen(function* () {
              const report = begin();
              const response = yield* request("PUT");
              const { status } = response;
              // A backend without confirmation keeps the answer it gave when it paused.
              if (status === 404 || status === 405) {
                report("unsupported", status);
                return true;
              }
              return (yield* readPause(response, report, token)) === token;
            }),
          { concurrency: "unbounded" },
        ).pipe(Effect.map((confirmed) => confirmed.every(Boolean))),
      ),
      pauseBackends: withDeadline("POST", 10, (begin) =>
        Effect.gen(function* () {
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
            const report = begin();
            const held = yield* Effect.acquireRelease(
              request("POST").pipe(Effect.flatMap((response) => readPause(response, report))),
              (lease) =>
                lease === null
                  ? Effect.void
                  : Effect.sync(() => leases.delete(lease)).pipe(
                      Effect.andThen(request("DELETE", lease)),
                      Effect.timeoutOption(Duration.seconds(2)),
                      Effect.ignore,
                    ),
              // Let the deadline cancel a stalled POST and release earlier leases. The server
              // expires any pause whose response never reached us.
              { interruptible: true },
            );
            if (held === null) return false;
            leases.set(held, (method) => request(method, held));
          }
          return true;
        }),
      ),
    });
  }),
);
