import * as NetAddress from "effect/net/NetAddress";
import * as Result from "effect/Result";
import type * as Electron from "electron";
import {
  OPENDESIGN_GUEST_HOST,
  type OpenDesignRequestGate,
} from "../electron/OpenDesignRuntime.ts";
import {
  PRESENTON_GUEST_HOST,
  PRODUCTIVITY_GUEST_HOST,
  POSTHOG_GUEST_HOST,
  type PosthogRequestGate,
} from "../electron/PosthogRequestGate.ts";

// `*://` matches only http and https, so WebSocket schemes are listed separately.
const REMOTE_REQUEST_URL_PATTERNS = ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"];

export interface MainWindowRequestHeaderPolicy {
  readonly desktopOrigin: string;
  readonly mainWebContentsId: number;
  readonly clerkFrontendApiHostname?: string | undefined;
  readonly devServerOrigin?: string | undefined;
  readonly isDevelopment: boolean;
  /** Stamps requests the PostHog app's own frame makes to its host. Without it that host refuses all. */
  readonly openDesignGate?: OpenDesignRequestGate | undefined;
  readonly productivityGate?: PosthogRequestGate | undefined;
  readonly presentonGate?: PosthogRequestGate | undefined;
  readonly posthogGate?: PosthogRequestGate | undefined;
}

export interface MainWindowRequestHeaderDetails {
  readonly url: string;
  readonly method?: string | undefined;
  readonly webContentsId?: number | undefined;
  readonly frame?:
    | { readonly parent: { readonly url?: string } | null; readonly url?: string }
    | null
    | undefined;
  readonly requestHeaders: Record<string, string>;
}

function normalizeHostname(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.$/, "");
}

function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    Result.match(NetAddress.ipFromString(hostname), {
      onSuccess: NetAddress.isLoopback,
      onFailure: () => false,
    })
  );
}

function toHttpOrigin(url: URL): string {
  if (url.protocol === "ws:") {
    return `http://${url.host}`;
  }
  if (url.protocol === "wss:") {
    return `https://${url.host}`;
  }
  return url.origin;
}

function isSubframe(details: MainWindowRequestHeaderDetails): boolean {
  try {
    return details.frame != null && details.frame.parent !== null;
  } catch {
    return true;
  }
}

function hasExactDesktopOriginHeader(
  requestHeaders: Record<string, string>,
  desktopOrigin: string,
): boolean {
  let matched = false;
  for (const [name, value] of Object.entries(requestHeaders)) {
    if (name.toLowerCase() !== "origin") continue;
    if (value !== desktopOrigin) return false;
    matched = true;
  }
  return matched;
}

// PostHog Cloud answers CORS only when it sees the page Origin. Without it the replay
// config read fails and posthog-js never records. Exact HTTPS hosts only.
const POSTHOG_CLOUD_HOSTNAMES: ReadonlySet<string> = new Set([
  "us.i.posthog.com",
  "us-assets.i.posthog.com",
  "eu.i.posthog.com",
  "eu-assets.i.posthog.com",
]);

function shouldPreserveOriginHeader(policy: MainWindowRequestHeaderPolicy, url: URL): boolean {
  const hostname = normalizeHostname(url.hostname);
  if (url.protocol === "https:" && url.port === "" && POSTHOG_CLOUD_HOSTNAMES.has(hostname)) {
    return true;
  }
  if (
    policy.clerkFrontendApiHostname !== undefined &&
    hostname === normalizeHostname(policy.clerkFrontendApiHostname)
  ) {
    return true;
  }
  if (!policy.isDevelopment) return false;
  if (policy.devServerOrigin !== undefined && toHttpOrigin(url) === policy.devServerOrigin) {
    return true;
  }
  return isLoopbackHostname(hostname);
}

/**
 * Strips Electron's synthetic `Origin` (`t3code://app`) and `Sec-Fetch-*` headers on outbound
 * main-window requests so origin-checking reverse proxies treat Desktop like native T3 clients.
 */
export function stripDesktopOriginHeaders(
  policy: MainWindowRequestHeaderPolicy,
  details: MainWindowRequestHeaderDetails,
): Record<string, string> | undefined {
  if (details.webContentsId !== policy.mainWebContentsId) return undefined;
  if (isSubframe(details)) return undefined;
  if (!hasExactDesktopOriginHeader(details.requestHeaders, policy.desktopOrigin)) {
    return undefined;
  }

  const parsedUrl = URL.parse(details.url);
  if (parsedUrl === null || shouldPreserveOriginHeader(policy, parsedUrl)) {
    return undefined;
  }

  const nextHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(details.requestHeaders)) {
    const lowerName = name.toLowerCase();
    if (lowerName === "origin" || lowerName.startsWith("sec-fetch-")) continue;
    nextHeaders[name] = value;
  }
  return nextHeaders;
}

// Electron keeps one onBeforeSendHeaders listener per session. A request from any
// other window must have any supplied claim stripped without receiving a stamp.
function guestGates(policy: MainWindowRequestHeaderPolicy) {
  return {
    [POSTHOG_GUEST_HOST]: policy.posthogGate,
    [OPENDESIGN_GUEST_HOST]: policy.openDesignGate,
    [PRODUCTIVITY_GUEST_HOST]: policy.productivityGate,
    [PRESENTON_GUEST_HOST]: policy.presentonGate,
  };
}

export function mainWindowRequestHeaders(
  policy: MainWindowRequestHeaderPolicy,
  details: MainWindowRequestHeaderDetails,
): Record<string, string> | undefined {
  const host = URL.parse(details.url)?.hostname;
  const gates: Readonly<Record<string, PosthogRequestGate | OpenDesignRequestGate | undefined>> =
    guestGates(policy);
  const gate = host && Object.hasOwn(gates, host) ? gates[host] : undefined;
  if (gate) {
    return gate.stamp({
      method: details.method,
      url: details.url,
      requestHeaders: details.requestHeaders,
      frame: details.webContentsId === policy.mainWebContentsId ? details.frame : null,
    });
  }
  return stripDesktopOriginHeaders(policy, details);
}

export function installMainWindowRemoteRequestHeaderPolicy(
  session: Pick<Electron.Session, "webRequest">,
  policy: MainWindowRequestHeaderPolicy,
): () => void {
  const scheme = URL.parse(policy.desktopOrigin)?.protocol;
  const patterns = Object.entries(guestGates(policy)).flatMap(([host, gate]) =>
    scheme && gate ? [scheme + "//" + host + "/*"] : [],
  );
  session.webRequest.onBeforeSendHeaders(
    { urls: [...REMOTE_REQUEST_URL_PATTERNS, ...patterns] },
    (details, callback) => {
      const requestHeaders = mainWindowRequestHeaders(policy, details);
      callback(requestHeaders === undefined ? {} : { requestHeaders });
    },
  );
  return () => {
    session.webRequest.onBeforeSendHeaders(null);
  };
}
