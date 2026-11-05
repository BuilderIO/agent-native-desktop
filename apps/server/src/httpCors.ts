import { ORCHESTRATION_PROTOCOL_HEADER } from "@t3tools/contracts";

export const browserApiCorsAllowedMethods = ["GET", "POST", "OPTIONS"] as const;
export const browserApiCorsAllowedHeaders = [
  "authorization",
  "b3",
  "traceparent",
  "content-type",
  "dpop",
  ORCHESTRATION_PROTOCOL_HEADER,
] as const;

/**
 * Desktop renderer origins allowed to make credentialed API calls. The packaged app runs on the
 * production scheme and a proof/QA build runs on the proof scheme, which the brand transform renames
 * to `agentnative-app` - so that origin must be here or the renderer cannot establish its session
 * against its own local environment (it renders "Environment disconnected" instead).
 */
export const DESKTOP_RENDERER_ORIGINS = [
  "agentnative-app://app",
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
