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
    /** Electron clears the listener when this is called with null; that is how `close()` lets go of it. */
    onBeforeSendHeaders(
      filter: { urls: string[] } | null,
      listener: ((details: HeaderRequestDetails, callback: HeaderCallback) => void) | null,
    ): void;
  };
};

export type GatewayOriginOptions = {
  /** Origins of the hosted apps, each taken from the catalog entry the window itself loads. */
  readonly origins: readonly string[];
  /** The port bound by this launch, or null while there is none (or before the backend is up). */
  readonly boundPort: () => number | null;
  /** Reports a port lookup that threw, so a broken lookup is visible instead of silently sending nothing. */
  readonly onError?: (error: unknown) => void;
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
 * The port on a URL that is this machine's plain-http loopback, or null. A URL with no explicit port means
 * 80, which is not a port this process bound; a non-loopback or non-http URL is not a gateway the app can
 * come back to. `URL.hostname` keeps the brackets on an IPv6 literal, so both forms are accepted.
 */
export function desktopGatewayPortFrom(baseUrl: string | URL | null | undefined): number | null {
  if (!baseUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  const loopback =
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "::1" ||
    parsed.hostname === "[::1]";
  if (parsed.protocol !== "http:" || !loopback) return null;
  return parsed.port ? Number(parsed.port) : null;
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

type GatewayHeaders = (details: HeaderRequestDetails) => Record<string, string>;
const gatewayHeaders = new WeakMap<object, GatewayHeaders>();
const previewSessions = new WeakSet<object>();

// Electron keeps only the last onBeforeSendHeaders listener per session.
export function usePreviewGatewayHeaders(session: GatewayOriginSession) {
  previewSessions.add(session.webRequest);
  return (details: HeaderRequestDetails) =>
    gatewayHeaders.get(session.webRequest)?.(details) ?? details.requestHeaders;
}

/** Installs the header on the session and returns the disposer that removes it again. */
export function installGatewayOriginHeader(
  session: GatewayOriginSession,
  options: GatewayOriginOptions,
): () => void {
  const origins = new Set(options.origins.map((origin) => new URL(origin).origin));
  if (origins.size === 0) return () => {};
  const filter = { urls: [...origins].map((origin) => `${origin}/*`) };
  const apply: GatewayHeaders = (details) => {
    let requestHeaders = details.requestHeaders;
    // A rendered page can set this header itself; only this process may state which port is the gateway,
    // so an incoming value is dropped before the real one (if any) is written. The page picks the casing,
    // so the name is matched case-insensitively - otherwise `X-Agent-...-Origin` would ride through beside
    // the real value and the hosted app would have two claims to choose from.
    for (const name of Object.keys(requestHeaders)) {
      if (name.toLowerCase() === DESKTOP_GATEWAY_ORIGIN_HEADER) {
        if (requestHeaders === details.requestHeaders)
          requestHeaders = { ...details.requestHeaders };
        delete requestHeaders[name];
      }
    }
    if (isHostedAppRequest(details.url, origins)) {
      let value: string | undefined;
      try {
        value = desktopGatewayOriginValue(options.boundPort());
      } catch (failure) {
        // A listener that throws here would fail the request it is supposed to describe; send nothing, but
        // say so, because a lookup that always throws turns this feature off without a trace.
        try {
          options.onError?.(failure);
        } catch {
          /* Reporting must not interrupt the request. */
        }
        value = undefined;
      }
      if (value) return { ...requestHeaders, [DESKTOP_GATEWAY_ORIGIN_HEADER]: value };
    }
    return requestHeaders;
  };
  gatewayHeaders.set(session.webRequest, apply);
  if (!previewSessions.has(session.webRequest)) {
    session.webRequest.onBeforeSendHeaders(filter, (details, callback) =>
      callback({ requestHeaders: apply(details) }),
    );
  }
  return () => {
    if (gatewayHeaders.get(session.webRequest) !== apply) return;
    gatewayHeaders.delete(session.webRequest);
    if (!previewSessions.has(session.webRequest))
      session.webRequest.onBeforeSendHeaders(null, null);
  };
}
