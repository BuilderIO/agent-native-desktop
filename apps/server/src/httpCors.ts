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
