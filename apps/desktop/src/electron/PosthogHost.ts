// What the PostHog page may ask of the shell once it is signed in: start, cancel and end a sign-in,
// and read the project through a proxy that adds the access token. The page never sees the token.
// Desktop requests need the PostHog frame stamp. A paired phone has a separate read-only route.
import { posthogConfigScript, posthogPreflight } from "./PosthogShell.ts";
import { type PosthogRequestGate } from "./PosthogRequestGate.ts";
import {
  parsePosthogRegion,
  PosthogUnavailableError,
  type PosthogAuth,
  type PosthogAuthStatus,
} from "./PosthogAuth.ts";

const posthogHostHeader = "x-agent-native-posthog";

const MAX_BODY_BYTES = 25 * 1024 * 1024;
const MAX_HOPS = 3;
const UPSTREAM_TIMEOUT_MS = 90_000;
// PostHog is a working app here: dashboards, insights and settings are created, changed and deleted.
// What a request may change is decided by the scopes the user granted, not by this list.
const API_METHODS = new Set(["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"]);
const READ_METHODS = new Set(["GET", "HEAD"]);
// Only what a request needs to be understood. Cookies, credentials and the page's own origin stay here.
const FORWARDED_REQUEST_HEADERS = ["accept", "accept-language", "content-type"] as const;
const RETURNED_RESPONSE_HEADERS = [
  "content-type",
  "content-disposition",
  "content-language",
  "retry-after",
] as const;

export type PosthogHostTarget =
  | { readonly kind: "auth"; readonly action: "status" | "start" | "cancel" | "logout" }
  | { readonly kind: "api" };

export function posthogHostTarget(pathname: string): PosthogHostTarget | undefined {
  const auth = /^\/agent-native\/posthog\/auth\/(status|start|cancel|logout)$/.exec(pathname);
  if (auth) return { kind: "auth", action: auth[1] as "status" | "start" | "cancel" | "logout" };
  if (pathname.startsWith("/api/") || pathname.startsWith("/uploaded_media/")) {
    return { kind: "api" };
  }
  return undefined;
}

function json(status: number, body: unknown, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}

function safeApiPath(url: URL): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return false;
  }
  return (
    !decoded.includes("\\") &&
    !decoded.split("/").some((segment) => segment === "." || segment === "..") &&
    (url.pathname.startsWith("/api/") || url.pathname.startsWith("/uploaded_media/"))
  );
}

export interface PosthogHost {
  handle(
    request: Request,
    target: PosthogHostTarget,
    headers: Record<string, string>,
  ): Promise<Response>;
  /** What the page learns about its session, or nothing for a request that is not the PostHog frame's. */
  config(request: Request): Promise<{ signedIn: PosthogAuthStatus["signedIn"] } | null>;
  /** The paired phone never starts, ends or changes the Mac's sign-in. */
  phone(request: Request): Promise<Response>;
  signOut(): Promise<void>;
}

export function createPosthogHost(
  auth: PosthogAuth,
  options: { readonly gate: PosthogRequestGate; readonly fetch?: typeof fetch },
): PosthogHost {
  const doFetch = options.fetch ?? fetch;

  async function authRoute(
    action: "status" | "start" | "cancel" | "logout",
    request: Request,
    headers: Record<string, string>,
  ) {
    if ((action === "status") !== (request.method === "GET")) {
      return json(405, { error: "Method not allowed." }, headers);
    }
    if (action !== "status" && request.headers.get(posthogHostHeader) !== "1") {
      return json(403, { error: "Not allowed." }, headers);
    }
    try {
      if (action === "start") {
        const body = (await request.json().catch(() => null)) as { region?: unknown } | null;
        await auth.start(parsePosthogRegion(body?.region));
      } else if (action === "cancel") {
        auth.cancel();
      } else if (action === "logout") {
        await auth.logout();
      }
    } catch (cause) {
      return json(
        400,
        { error: cause instanceof Error ? cause.message : "PostHog sign-in is not available." },
        headers,
      );
    }
    return json(200, await auth.status(), headers);
  }

  async function sendUpstream(
    request: Request,
    bearer: { host: string; token: string },
    body: ArrayBuffer | undefined,
  ): Promise<Response> {
    const source = new URL(request.url);
    let url = new URL(source.pathname + source.search, bearer.host);
    let method = request.method;
    let payload = body;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const upstream = new Headers();
      for (const name of FORWARDED_REQUEST_HEADERS) {
        const value = request.headers.get(name);
        if (value) upstream.set(name, value);
      }
      upstream.set("authorization", `Bearer ${bearer.token}`);
      const response = await doFetch(url, {
        method,
        headers: upstream,
        redirect: "manual",
        ...(payload?.byteLength && !READ_METHODS.has(method) ? { body: payload } : {}),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
      });
      if (response.status < 300 || response.status >= 400) return response;
      // Follow only inside the region's own API. A redirect never carries the token anywhere else.
      const location = response.headers.get("location");
      const next = location ? new URL(location, url) : undefined;
      if (!next || next.origin !== bearer.host || !safeApiPath(next)) {
        throw new PosthogUnavailableError("PostHog redirected the request.");
      }
      url = next;
      if (response.status !== 307 && response.status !== 308) {
        method = "GET";
        payload = undefined;
      }
    }
    throw new PosthogUnavailableError("PostHog redirected the request too many times.");
  }

  async function apiRoute(request: Request, headers: Record<string, string>) {
    const url = new URL(request.url);
    if (!API_METHODS.has(request.method))
      return json(405, { error: "Method not allowed." }, headers);
    if (!safeApiPath(url)) return json(403, { error: "Not allowed." }, headers);
    if (url.pathname.startsWith("/uploaded_media/") && !READ_METHODS.has(request.method)) {
      return json(405, { error: "Method not allowed." }, headers);
    }
    let body: ArrayBuffer | undefined;
    if (!READ_METHODS.has(request.method)) {
      body = await request.arrayBuffer();
      if (body.byteLength > MAX_BODY_BYTES)
        return json(413, { error: "Request too large." }, headers);
    }
    const signedOut = () =>
      json(
        401,
        { type: "authentication_error", code: "signed_out", detail: "Sign in to PostHog again." },
        headers,
      );
    try {
      let bearer = await auth.bearer();
      if (!bearer) return signedOut();
      let response = await sendUpstream(request, bearer, body);
      if (response.status === 401) {
        // The token may have been revoked or expired early. Refresh once and replay the request.
        await response.body?.cancel();
        bearer = await auth.bearer({ force: true });
        if (!bearer) return signedOut();
        response = await sendUpstream(request, bearer, body);
      }
      const out: Record<string, string> = { ...headers };
      for (const name of RETURNED_RESPONSE_HEADERS) {
        const value = response.headers.get(name);
        if (value) out[name] = value;
      }
      const empty = request.method === "HEAD" || [204, 205, 304].includes(response.status);
      return new Response(empty ? null : response.body, { status: response.status, headers: out });
    } catch (cause) {
      if (request.signal.aborted) return new Response(null, { status: 499 });
      return json(
        503,
        {
          type: "server_error",
          code: "posthog_unavailable",
          detail:
            cause instanceof PosthogUnavailableError
              ? cause.message
              : "PostHog could not be reached.",
        },
        headers,
      );
    }
  }

  return {
    handle(request, target, headers) {
      if (!options.gate.authorize(request)) {
        return Promise.resolve(json(403, { error: "Not allowed." }, headers));
      }
      return target.kind === "auth"
        ? authRoute(target.action, request, headers)
        : apiRoute(request, headers);
    },
    async config(request) {
      return options.gate.authorize(request) ? { signedIn: (await auth.status()).signedIn } : null;
    },
    async phone(request) {
      const path = new URL(request.url).pathname;
      if (path === "/agent-native-config.js" && request.method === "GET") {
        return new Response(posthogConfigScript((await auth.status()).signedIn), {
          headers: { "Content-Type": "text/javascript" },
        });
      }
      if (path.startsWith("/_preflight") && request.method === "GET")
        return Response.json(posthogPreflight);
      if (path === "/agent-native/posthog/auth/status" && request.method === "GET")
        return Response.json(await auth.status());
      // Viewing analytics requires POST to run a query, never arbitrary writes.
      if (
        posthogHostTarget(path)?.kind !== "api" ||
        (!READ_METHODS.has(request.method) &&
          !(
            request.method === "POST" &&
            /^\/api\/(?:projects|environments)\/(?:[0-9]+|@current)\/query\/?$/.test(path)
          ))
      )
        return new Response(null, { status: 403 });
      return apiRoute(request, {});
    },
    signOut: () => auth.logout(),
  };
}
