import { ORCHESTRATION_PROTOCOL_HEADER } from "@t3tools/contracts/environment";

export const browserApiCorsAllowedMethods = ["GET", "POST", "OPTIONS"] as const;
export const browserApiCorsAllowedHeaders = [
  "authorization",
  "b3",
  "traceparent",
  "content-type",
  "content-encoding",
  "dpop",
  "if-none-match",
  "if-modified-since",
  // Disk-image previews probe with a suffix range (`bytes=-512`), which is not CORS-safelisted.
  "range",
  ORCHESTRATION_PROTOCOL_HEADER,
] as const;
export const browserApiCorsExposedHeaders = ["etag", "content-range", "content-encoding"] as const;

/**
 * Desktop renderer origins allowed to make credentialed API calls. The packaged app runs on the
 * production scheme and a proof/QA build runs on its isolated scheme, so both origins must be here
 * or the renderer cannot establish its session
 * against its own local environment (it renders "Environment disconnected" instead).
 */
export const DESKTOP_RENDERER_ORIGINS = [
  "agentnative-app://app",
  "agent-native-proof://app",
  "t3code://app",
  "t3code-dev://app",
] as const;

/** Which origins may call the browser/protocol API, and whether credentials are allowed. The desktop
 * renderer is always cross-origin (it runs on an app scheme) and its session is a cookie, so packaged
 * builds need an explicit allowlist with credentials; a wildcard makes the browser reject the response
 * and the app then renders "Environment disconnected". */
export function resolveBrowserApiCorsOptions(input: {
  readonly devOrigin: string | undefined;
  readonly devAllowedOrigins: ReadonlyArray<string>;
}): { readonly allowedOrigins: ReadonlyArray<string>; readonly credentials: true } {
  return {
    allowedOrigins: [
      ...new Set([
        ...(input.devOrigin ? [input.devOrigin] : []),
        ...DESKTOP_RENDERER_ORIGINS,
        ...input.devAllowedOrigins,
      ]),
    ],
    credentials: true,
  };
}

/** MCP refuses every browser Origin with 403, so the browser CORS layer must not answer for it. */
export const MCP_HTTP_PATH = "/mcp";
