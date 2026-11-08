// @effect-diagnostics nodeBuiltinImport:off -- Private-descriptor transport only; no Node import.
import type { BuilderAuthRouteHost } from "./backgroundAuthRoute.ts";
export type { BuilderAuthRouteHost } from "./backgroundAuthRoute.ts";

/** Uses the existing private channel; protocol failures return an opaque unavailable status. */
export const BUILDER_AUTH_ROUTE_METHOD = "builderAuth.route";
export const BUILDER_AUTH_RELEASE_METHOD = "builderAuth.release";

export type PrivateChannelCall = (
  method: string,
  args: unknown,
  signal?: AbortSignal,
  timeoutMs?: number,
) => Promise<unknown>;

export function createBuilderAuthRouteClient(input: {
  readonly call: PrivateChannelCall;
  readonly routeTimeoutMs?: number;
  readonly releaseTimeoutMs?: number;
}): BuilderAuthRouteHost {
  const routeTimeoutMs = input.routeTimeoutMs ?? 30_000;
  const releaseTimeoutMs = input.releaseTimeoutMs ?? 10_000;
  const call = input.call;
  const unavailable = Object.freeze({ status: "unavailable" as const });
  return Object.freeze({
    async route(mint: Readonly<{ authUrl: string; callbackUrl: string }>, signal: AbortSignal) {
      try {
        return await call(
          BUILDER_AUTH_ROUTE_METHOD,
          { authUrl: mint.authUrl, callbackUrl: mint.callbackUrl },
          signal,
          routeTimeoutMs,
        );
      } catch {
        // A closed or cancelled channel is fail-closed; the caller refuses the connect.
        return unavailable;
      }
    },
    async release(targetId: string, signal: AbortSignal) {
      try {
        return await call(BUILDER_AUTH_RELEASE_METHOD, { targetId }, signal, releaseTimeoutMs);
      } catch {
        return unavailable;
      }
    },
  });
}
