import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as NetService from "@t3tools/shared/Net";

/** First port the desktop tries; the scan walks upward from here. */
export const DEFAULT_DESKTOP_BACKEND_PORT = 3773;
const MAX_TCP_PORT = 65_535;
/** Probe every host the backend may bind: a port free on loopback can still be taken on `::`. */
export const DESKTOP_BACKEND_PORT_PROBE_HOSTS = ["127.0.0.1", "0.0.0.0", "::"] as const;

const HOME_PORT_SLOTS = 64;

/**
 * Where the scan begins. An isolated profile starts at a slot derived from its own state directory so
 * two homes launched at the same instant do not both probe 3773 as free. The real profile keeps 3773.
 */
export function backendScanStart(homeKey?: string): number {
  if (homeKey === undefined) return DEFAULT_DESKTOP_BACKEND_PORT;
  let hash = 0x811c9dc5;
  for (let i = 0; i < homeKey.length; i += 1) {
    hash = Math.imul(hash ^ homeKey.charCodeAt(i), 0x01000193) >>> 0;
  }
  return DEFAULT_DESKTOP_BACKEND_PORT + (hash % HOME_PORT_SLOTS);
}

/**
 * The first port that is free on every probe host, or `none` when the range is exhausted.
 *
 * This is a probe, not a reservation: between returning and the server binding, another copy of the
 * app can take the same port. Two instances launched milliseconds apart do exactly that, which is why
 * a failed start re-runs this rather than retrying the port it already lost.
 */
export const findFreeBackendPort = Effect.fn("desktop.backendPort.findFree")(function* (
  homeKey?: string,
) {
  const net = yield* NetService.NetService;
  for (let port = backendScanStart(homeKey); port <= MAX_TCP_PORT; port += 1) {
    let availableOnEveryHost = true;
    for (const host of DESKTOP_BACKEND_PORT_PROBE_HOSTS) {
      if (!(yield* net.canListenOnHost(port, host))) {
        availableOnEveryHost = false;
        break;
      }
    }
    if (availableOnEveryHost) return Option.some(port);
  }
  return Option.none<number>();
});
