/**
 * Tells the hosted app which loopback origin its own desktop gateway listens on, so a sign-in that leaves
 * the app can be returned to the desktop that sent it instead of a default. The value is the port this
 * process bound or no header at all: a header carrying a guess sends a real sign-in nowhere.
 */

/** Read by the hosted app's server; the name is the contract, so it is not configurable. */
export const DESKTOP_GATEWAY_ORIGIN_HEADER = "x-agent-native-desktop-gateway-origin";

type HeaderRequestDetails = {
  url: string;
  requestHeaders: Record<string, string>;
};

type HeaderCallback = (response: { requestHeaders: Record<string, string> }) => void;

/** The slice of Electron's webRequest this module needs, narrowed so a fake can implement it faithfully. */
export type GatewayOriginSession = {
  webRequest: {
    onBeforeSendHeaders(
      filter: { urls: string[] },
      listener: (details: HeaderRequestDetails, callback: HeaderCallback) => void,
    ): void;
  };
};

export type GatewayOriginOptions = {
  /** Origins of the hosted apps, each taken from the catalog entry the window itself loads. */
  readonly origins: readonly string[];
  /** The port bound by this launch, or null while there is none (or before the backend is up). */
  readonly boundPort: () => number | null;
};

/**
 * The header value for a bound port, or undefined when there is no port this launch can claim. A port is
 * only usable as an integer in 1..65535; anything else keeps the header off the request.
 */
export function desktopGatewayOriginValue(port: number | null | undefined): string | undefined {
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)
    return undefined;
  return `http://127.0.0.1:${port}`;
}

/**
 * True when the URL belongs to the hosted app host itself. Path is not consulted: one origin serves every
 * app, and the gateway's own port is reachable from each of them.
 */
function isHostedAppRequest(url: string, origins: ReadonlySet<string>): boolean {
  try {
    const parsed = new URL(url);
    return origins.has(parsed.origin);
  } catch {
    return false;
  }
}

export function installGatewayOriginHeader(
  session: GatewayOriginSession,
  options: GatewayOriginOptions,
): void {
  const origins = new Set(options.origins.map((origin) => new URL(origin).origin));
  if (origins.size === 0) return;
  const filter = { urls: [...origins].map((origin) => `${origin}/*`) };
  session.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const requestHeaders = { ...details.requestHeaders };
    // A rendered page can set this header itself; only this process may state which port is the gateway,
    // so an incoming value is dropped before the real one (if any) is written.
    delete requestHeaders[DESKTOP_GATEWAY_ORIGIN_HEADER];
    if (isHostedAppRequest(details.url, origins)) {
      let value: string | undefined;
      try {
        value = desktopGatewayOriginValue(options.boundPort());
      } catch {
        // A listener that throws here would fail the request it is supposed to describe; send nothing.
        value = undefined;
      }
      if (value) requestHeaders[DESKTOP_GATEWAY_ORIGIN_HEADER] = value;
    }
    callback({ requestHeaders });
  });
}
