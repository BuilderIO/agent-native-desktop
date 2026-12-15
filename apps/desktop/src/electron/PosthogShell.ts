// The PostHog frontend was built to be rendered by its Django backend. This module answers the
// few non-asset requests that backend would, so the unmodified web UI can run from the local shell.

export interface PosthogClientIds {
  readonly us?: string;
  readonly eu?: string;
}

const CLIENT_ID = /^[A-Za-z0-9]{20,64}$/;

export function readPosthogClientIds(env: NodeJS.ProcessEnv): PosthogClientIds {
  const pick = (value: string | undefined) => (value && CLIENT_ID.test(value) ? value : undefined);
  const us = pick(env.AGENT_NATIVE_POSTHOG_CLIENT_ID_US);
  const eu = pick(env.AGENT_NATIVE_POSTHOG_CLIENT_ID_EU);
  return { ...(us ? { us } : {}), ...(eu ? { eu } : {}) };
}

export const posthogCloudHosts = ["https://us.posthog.com", "https://eu.posthog.com"] as const;

// The shell never gets the browser's whole network: only the two cloud regions it signs in to.
export function posthogContentSecurityPolicy(base: string): string {
  return base
    .replace("connect-src 'self' blob:", `connect-src 'self' blob: ${posthogCloudHosts.join(" ")}`)
    .replace("img-src 'self' blob: data:", "img-src 'self' blob: data: https:");
}

export type PosthogTarget =
  | { readonly kind: "config" }
  | { readonly kind: "preflight" }
  | { readonly kind: "file"; readonly name: string }
  | { readonly kind: "shell" }
  | { readonly kind: "missing" };

export function posthogTarget(pathname: string): PosthogTarget {
  if (pathname === "/agent-native-config.js") return { kind: "config" };
  if (pathname.startsWith("/_preflight")) return { kind: "preflight" };
  if (pathname.startsWith("/static/")) {
    const name = pathname.slice("/static/".length);
    return name ? { kind: "file", name } : { kind: "missing" };
  }
  // The API belongs to the signed-in region. Nothing here may answer it.
  if (pathname.startsWith("/api/")) return { kind: "missing" };
  return { kind: "shell" };
}

export function posthogConfigScript(ids: PosthogClientIds): string {
  return `window.JS_URL="";window.AGENT_NATIVE_POSTHOG=${JSON.stringify({ clientIds: ids })};`;
}

// The shape a self-hosted instance reports when it is ready. Cloud features come from the region.
export const posthogPreflight = {
  django: true,
  redis: true,
  plugins: true,
  celery: true,
  db: true,
  initiated: true,
  cloud: false,
  demo: false,
  realm: "hosted-clickhouse",
  available_social_auth_providers: {},
  can_create_org: false,
  email_service_available: false,
  is_debug: false,
  opt_out_capture: true,
  object_storage: false,
  region: null,
} as const;

// build.mjs writes index.html as a Django template with a stable-chunk variant and a default
// variant. The standalone shell has no backend to choose, so it keeps the default boot script,
// which loads the entry the build also wrote, and drops the per-request script nonce.
export function renderPosthogShell(template: string): string {
  const html = template
    .replace(/\{% if stable_chunks %\}[\s\S]*?\{% else %\}([\s\S]*?)\{% endif %\}/, "$1")
    .replace(/ nonce="\{\{ request\.csp_nonce \}\}"/g, "");
  if (html.includes("{%") || html.includes("{{")) {
    throw new Error("PostHog build did not produce its standalone shell.");
  }
  return html;
}
