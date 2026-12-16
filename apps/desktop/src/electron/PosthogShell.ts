// The PostHog frontend was built to be rendered by its Django backend. This module answers the
// few non-asset requests that backend would, so the unmodified web UI can run from the local shell.

export interface PosthogClientIds {
  readonly us?: string;
  readonly eu?: string;
}

// A client the organization registered with PostHog itself. Without one, each install registers its
// own public client when its user signs in. The id goes to the main process only, never to the page.
const CLIENT_ID = /^[A-Za-z0-9._~:/-]{8,2048}$/;

export function readPosthogClientIds(env: NodeJS.ProcessEnv): PosthogClientIds {
  const pick = (value: string | undefined) => (value && CLIENT_ID.test(value) ? value : undefined);
  const us = pick(env.AGENT_NATIVE_POSTHOG_CLIENT_ID_US);
  const eu = pick(env.AGENT_NATIVE_POSTHOG_CLIENT_ID_EU);
  return { ...(us ? { us } : {}), ...(eu ? { eu } : {}) };
}

// The page talks only to this shell. The shell talks to the signed-in region on its behalf, so no
// cloud host is ever a page origin and CORS never decides who may read the project.
export function posthogContentSecurityPolicy(base: string): string {
  return base.replace("img-src 'self' blob: data:", "img-src 'self' blob: data: https:");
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
  // The API belongs to the signed-in region. The host answers it through the proxy or not at all.
  if (pathname.startsWith("/api/") || pathname.startsWith("/agent-native/")) {
    return { kind: "missing" };
  }
  return { kind: "shell" };
}

// Django sent a signed-out visitor to /login before the page loaded. The frontend never does: a 401
// from /api/users/@me/ leaves it with no user and a blank root on every route but the sign-in
// screen. So the shell sends a signed-out page there itself, before the frontend starts.
const SIGN_IN_REDIRECT =
  'if(location.pathname!=="/login"){var n=location.pathname+location.search+location.hash;' +
  'location.replace("/login"+(n==="/"?"":"?next="+encodeURIComponent(n)))}';

// A signed-in page tells the launcher which page it shows, so a rebuilt edition reopens the same
// dashboard instead of the home page. Only the embedding launcher hears it.
const ROUTE_REPORT =
  "(function(){var o=location.ancestorOrigins&&location.ancestorOrigins[0],p=window.parent;" +
  'if(!o||!p||p===window)return;var s=function(){p.postMessage({channel:"artcraft:route",' +
  "route:location.pathname+location.search+location.hash},o)};" +
  '["pushState","replaceState"].forEach(function(k){var f=history[k];' +
  "history[k]=function(){var r=f.apply(this,arguments);s();return r}});" +
  'window.addEventListener("popstate",s);window.addEventListener("hashchange",s);s()})();';

// The only thing the page learns about its session is which region is signed in.
export function posthogConfigScript(signedIn: "us" | "eu" | null): string {
  return `window.JS_URL="";window.AGENT_NATIVE_POSTHOG=${JSON.stringify({ signedIn })};${signedIn ? ROUTE_REPORT : SIGN_IN_REDIRECT}`;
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
