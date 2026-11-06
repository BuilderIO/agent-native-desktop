import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as NetService from "@t3tools/shared/Net";

/** First port the desktop tries; the scan walks upward from here. */
export const DEFAULT_DESKTOP_BACKEND_PORT = 3773;
const MAX_TCP_PORT = 65_535;
/** Probe every host the backend may bind: a port free on loopback can still be taken on `::`. */
export const DESKTOP_BACKEND_PORT_PROBE_HOSTS = ["127.0.0.1", "0.0.0.0", "::"] as const;

/**
 * The first port that is free on every probe host, or `none` when the range is exhausted.
 *
 * This is a probe, not a reservation: between returning and the server binding, another copy of the
 * app can take the same port. Two instances launched milliseconds apart do exactly that, which is why
 * a failed start re-runs this rather than retrying the port it already lost.
 */
export const findFreeBackendPort = Effect.fn("desktop.backendPort.findFree")(function* () {
  const net = yield* NetService.NetService;
  for (let port = DEFAULT_DESKTOP_BACKEND_PORT; port <= MAX_TCP_PORT; port += 1) {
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
