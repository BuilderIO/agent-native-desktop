// oxlint-disable effecttsgo/node-builtin-import -- A per-run secret and a constant-time comparison.
// Decides which requests may reach the PostHog host. Electron hands a protocol handler no Origin,
// Referer or Sec-Fetch-* header, and a cross-origin response from it is readable, so the handler
// cannot tell the PostHog page from any other guest, preview page or window. The browser process
// can: `webRequest` reports which frame made each request. The main window's header listener
// stamps a secret that only this process knows onto requests from the PostHog app's own frame, and
// the handler refuses everything that lacks it.
import * as NodeCrypto from "node:crypto";

export const POSTHOG_GUEST_HOST = "posthog.artcraft.invalid";
export const POSTHOG_FRAME_HEADER = "x-agent-native-posthog-frame";

export interface PosthogGateRequestDetails {
  readonly url: string;
  readonly requestHeaders: Record<string, string>;
  readonly frame?: { readonly url?: string | undefined } | null | undefined;
}

export interface PosthogRequestGate {
  /** The headers to send for a request to the PostHog host. Any claim the page made is dropped first. */
  stamp(details: PosthogGateRequestDetails): Record<string, string>;
  /** True only for a request the main process stamped. */
  authorize(request: Request): boolean;
}

// `URL.origin` is "null" for a custom scheme in Node, so the scheme and host are compared directly.
function originOf(url: URL | null): string | null {
  return url && url.host ? `${url.protocol}//${url.host}` : null;
}

export const PRODUCTIVITY_GUEST_HOST = "super-productivity.artcraft.invalid";
export const productivityRequestGate = createEditorRequestGate(
  PRODUCTIVITY_GUEST_HOST,
  "x-agent-native-productivity-frame",
);
export const PRESENTON_GUEST_HOST = "presenton.artcraft.invalid";
export const PRESENTON_FRAME_HEADER = "x-agent-native-presenton-frame";

export function createPosthogRequestGate(): PosthogRequestGate {
  return createEditorRequestGate(POSTHOG_GUEST_HOST, POSTHOG_FRAME_HEADER);
}

function createEditorRequestGate(host: string, header: string): PosthogRequestGate {
  const secret = NodeCrypto.randomBytes(32).toString("base64url");
  const expected = NodeCrypto.createHash("sha256").update(secret).digest();
  return {
    stamp(details) {
      const requestHeaders: Record<string, string> = {};
      for (const [name, value] of Object.entries(details.requestHeaders)) {
        if (name.toLowerCase() !== header) requestHeaders[name] = value;
      }
      const target = URL.parse(details.url);
      // A frame whose document was sandboxed away from its origin still reports its URL.
      const from = originOf(details.frame?.url ? URL.parse(details.frame.url) : null);
      if (target?.hostname === host && from !== null && from === originOf(target)) {
        requestHeaders[header] = secret;
      }
      return requestHeaders;
    },
    authorize(request) {
      const claim = request.headers.get(header);
      if (!claim) return false;
      return NodeCrypto.timingSafeEqual(
        NodeCrypto.createHash("sha256").update(claim).digest(),
        expected,
      );
    },
  };
}

/** One per process, shared by the main window's header listener and the launcher's PostHog host. */
export const posthogRequestGate = createPosthogRequestGate();
export const presentonRequestGate = createEditorRequestGate(
  PRESENTON_GUEST_HOST,
  PRESENTON_FRAME_HEADER,
);
