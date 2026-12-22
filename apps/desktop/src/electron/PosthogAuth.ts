// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/extends-native-error, effecttsgo/global-timers -- Binds a one-shot loopback callback, hashes the PKCE verifier and times the wait for the browser.
// Independent public OAuth client for the PostHog Cloud regions. The main process owns the whole
// flow: it registers this install as its own public client, signs in through the system browser
// with PKCE and a loopback callback, and keeps every token. The page that renders PostHog never
// receives one. See docs/internals/posthog-sign-in.md.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

export type PosthogRegion = "us" | "eu";

// Fixed on purpose. Nothing a page, a metadata document or a redirect says can move a token elsewhere.
const posthogRegions = {
  us: "https://us.posthog.com",
  eu: "https://eu.posthog.com",
} as const satisfies Record<PosthogRegion, string>;

// Read and write: PostHog here is a working app, and `x:write` also allows `x:read`.
// Every product scope the app's tabs call (checked against PostHog's OpenAPI schema; an unknown scope
// is silently dropped at registration). Never the `*` wildcard; billing, org members, access control
// and internal scopes stay out. See docs/internals/posthog-sign-in.md.
export const posthogScopes = [
  "user:write",
  "dashboard:write",
  "insight:write",
  "insight_variable:write",
  "event_definition:write",
  "property_definition:write",
  "action:write",
  "cohort:write",
  "annotation:write",
  "group:write",
  "person:write",
  "file_system:write",
  "file_system_shortcut:write",
  "health_issue:write",
  "conversation:write",
  "session_recording:write",
  "session_recording_playlist:write",
  "error_tracking:write",
  "feature_flag:write",
  "experiment:write",
  "experiment_holdout:write",
  "experiment_saved_metric:write",
  "survey:write",
  "early_access_feature:write",
  "notebook:write",
  "alert:write",
  "hog_function:write",
  "hog_flow:write",
  "warehouse_table:write",
  "warehouse_view:write",
  "external_data_source:write",
  "export:write",
  "batch_export:write",
  "endpoint:write",
  "subscription:write",
  "sharing_configuration:write",
  "comment:write",
  "heatmap:write",
  "dashboard_template:write",
  "integration:write",
  "logs:write",
  "llm_analytics:write",
  "web_analytics:write",
  "marketing_analytics:write",
  "customer_analytics:write",
  "evaluation:write",
  "dataset:write",
  "llm_prompt:write",
  "tracing:write",
  "metrics:write",
  "event_filter:write",
  "usage_metric:write",
  "organization:read",
  "project:read",
  "query:read",
  "activity_log:read",
  "plugin:read",
  "event:read",
  "ingestion_warning:read",
  "element:read",
  "uploaded_media:read",
] as const;

const requestedScope = posthogScopes.join(" ");

/** PostHog treats `x:write` as also allowing `x:read`, so either grants a read. */
function posthogGrantsRead(granted: ReadonlySet<string>, object: string): boolean {
  return granted.has(`${object}:read`) || granted.has(`${object}:write`);
}

const posthogClientName = "Agent-Native Desktop";
// RFC 8252 section 7.3: the server accepts any port for a registered 127.0.0.1 redirect.
const REGISTERED_REDIRECT = "http://127.0.0.1/oauth/callback";
const CALLBACK_PATH = "/oauth/callback";
const SKEW_MS = 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
const METADATA_TTL_MS = 60 * 60_000;
const CALLBACK_TIMEOUT_MS = 5 * 60_000;
const CLIENT_ID = /^[A-Za-z0-9._~:/-]{8,2048}$/;

export interface PosthogAuthStatus {
  readonly signedIn: PosthogRegion | null;
  readonly pending: PosthogRegion | null;
  readonly error: string | null;
}

export interface PosthogBearer {
  readonly region: PosthogRegion;
  readonly host: string;
  readonly token: string;
}

/** The host could not reach PostHog right now. The session is still valid. */
export class PosthogUnavailableError extends Error {
  override readonly name = "PosthogUnavailableError";
}

/** Holds one encrypted string. `persistent` is false when the OS cannot encrypt it. */
export interface PosthogSecretStore {
  readonly persistent: boolean;
  load(): Promise<string | null>;
  save(value: string): Promise<void>;
  clear(): Promise<void>;
}

export interface PosthogAuthDeps {
  readonly store: PosthogSecretStore;
  /** Opens a URL in the system browser. Resolves false when it could not. */
  readonly openExternal: (url: string) => Promise<boolean>;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** A client the organization registered itself, used instead of registering this install. */
  readonly configuredClients?: () => Partial<Record<PosthogRegion, string>>;
  /** Test seam: where regions live. Production always uses `posthogRegions`. */
  readonly regions?: Record<PosthogRegion, string>;
  readonly callbackTimeoutMs?: number;
}

interface Metadata {
  readonly authorization: string;
  readonly token: string;
  readonly revocation: string | null;
  readonly registration: string | null;
  readonly publicClients: boolean;
}

interface Session {
  readonly region: PosthogRegion;
  readonly refreshToken: string;
  readonly scope: string;
  /** The scope list asked for at sign-in. A different list means this grant is out of date. */
  readonly requested?: string;
}

interface Stored {
  readonly v: 1;
  readonly clients: Partial<Record<PosthogRegion, string>>;
  readonly session?: Session;
}

export function parsePosthogRegion(value: unknown): PosthogRegion {
  if (value === "us" || value === "eu") return value;
  throw new Error("Choose the US or EU PostHog Cloud region.");
}

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function sameString(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && NodeCrypto.timingSafeEqual(left, right);
}

// Upstream error text is never shown. Only a short machine code is, and only when it looks like one.
function errorCode(value: unknown): string | null {
  return typeof value === "string" && /^[a-z_]{3,40}$/.test(value) ? value : null;
}

function parseStored(raw: string | null): Stored {
  const empty: Stored = { v: 1, clients: {} };
  if (!raw) return empty;
  try {
    const data = JSON.parse(raw) as Partial<Stored>;
    if (data.v !== 1 || typeof data.clients !== "object" || data.clients === null) return empty;
    const clients: Partial<Record<PosthogRegion, string>> = {};
    for (const region of ["us", "eu"] as const) {
      const id = data.clients[region];
      if (typeof id === "string" && CLIENT_ID.test(id)) clients[region] = id;
    }
    const session = data.session;
    if (
      session &&
      (session.region === "us" || session.region === "eu") &&
      typeof session.refreshToken === "string" &&
      session.refreshToken &&
      typeof session.scope === "string"
    ) {
      return { v: 1, clients, session };
    }
    return { v: 1, clients };
  } catch {
    return empty;
  }
}

export interface PosthogAuth {
  status(): Promise<PosthogAuthStatus>;
  /** Registers this install if needed and opens the system browser. Finishes in the background. */
  start(region: unknown): Promise<void>;
  cancel(): void;
  /** Revokes the tokens and forgets them. The local session is gone even if revoking fails. */
  logout(): Promise<void>;
  /** A valid access token for the signed-in region, refreshed when it is about to expire. */
  bearer(options?: { readonly force?: boolean }): Promise<PosthogBearer | null>;
  /** Whether a region could sign this install in, without registering anything. */
  available(): Promise<boolean>;
  close(): void;
}

export function createPosthogAuth(deps: PosthogAuthDeps): PosthogAuth {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const regions = deps.regions ?? posthogRegions;
  const callbackTimeoutMs = deps.callbackTimeoutMs ?? CALLBACK_TIMEOUT_MS;

  let stored: Stored = { v: 1, clients: {} };
  let access: { token: string; expiresAt: number } | undefined;
  let lastError: string | null = null;
  let refreshing: Promise<PosthogBearer | null> | undefined;
  let pending: { region: PosthogRegion; abort: AbortController } | undefined;
  const metadataCache = new Map<PosthogRegion, { at: number; value: Metadata }>();

  const ready = (async () => {
    stored = parseStored(await deps.store.load().catch(() => null));
    const session = stored.session;
    if (session && session.requested !== requestedScope) {
      // Signed in before the scope list changed. Scopes never grow on refresh and the old registration
      // caps them, so forget both and ask the person to sign in again with the full list.
      const { session: _old, ...rest } = stored;
      stored = rest as Stored;
      const clientId = deps.configuredClients?.()[session.region] ?? stored.clients[session.region];
      if (!deps.configuredClients?.()[session.region]) forgetClient(session.region);
      lastError = "PostHog needs new permissions. Sign in again.";
      await persist();
      if (clientId) void revokeOld(session, clientId);
    }
  })();

  // Writes go one at a time, each saving the state as it is when its turn comes, so the file always
  // ends as the latest state and two writers never share a temporary file.
  let writing: Promise<void> = Promise.resolve();
  function persist(): Promise<void> {
    writing = writing.then(async () => {
      const empty = !stored.session && Object.keys(stored.clients).length === 0;
      if (empty) return deps.store.clear().catch(() => undefined);
      if (!deps.store.persistent) return;
      await deps.store.save(JSON.stringify(stored)).catch(() => undefined);
    });
    return writing;
  }

  async function request(url: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await doFetch(url, {
        redirect: "error",
        ...init,
        signal: AbortSignal.any([
          AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          ...(init.signal ? [init.signal] : []),
        ]),
      });
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError" && init.signal?.aborted) {
        throw cause;
      }
      throw new PosthogUnavailableError("PostHog could not be reached.");
    }
  }

  function endpoint(region: PosthogRegion, value: unknown): string | null {
    if (typeof value !== "string") return null;
    try {
      const url = new URL(value);
      return url.origin === regions[region] ? url.href : null;
    } catch {
      return null;
    }
  }

  async function discover(region: PosthogRegion): Promise<Metadata> {
    const cached = metadataCache.get(region);
    if (cached && now() - cached.at < METADATA_TTL_MS) return cached.value;
    const response = await request(`${regions[region]}/.well-known/oauth-authorization-server`);
    if (!response.ok) throw new PosthogUnavailableError("PostHog sign-in is not available.");
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const methods = (key: string) =>
      Array.isArray(data?.[key]) ? (data?.[key] as unknown[]) : ([] as unknown[]);
    const authorization = endpoint(region, data?.authorization_endpoint);
    const token = endpoint(region, data?.token_endpoint);
    if (
      !data ||
      data.issuer !== regions[region] ||
      !authorization ||
      !token ||
      !methods("code_challenge_methods_supported").includes("S256")
    ) {
      throw new Error("PostHog sign-in is not available.");
    }
    const value: Metadata = {
      authorization,
      token,
      revocation: endpoint(region, data.revocation_endpoint),
      registration: endpoint(region, data.registration_endpoint),
      publicClients: methods("token_endpoint_auth_methods_supported").includes("none"),
    };
    metadataCache.set(region, { at: now(), value });
    return value;
  }

  // The client id is not a secret. Registering is the documented RFC 7591 path for a client that
  // has no registration of its own. It happens once per install and region, when its user signs in.
  async function clientFor(region: PosthogRegion, meta: Metadata): Promise<string> {
    const configured = deps.configuredClients?.()[region];
    if (configured) return configured;
    const known = stored.clients[region];
    if (known) return known;
    if (!meta.registration || !meta.publicClients) {
      throw new Error("PostHog does not accept new sign-in apps for this region.");
    }
    const response = await request(meta.registration, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_name: posthogClientName,
        redirect_uris: [REGISTERED_REDIRECT],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: requestedScope,
      }),
    });
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (
      response.status !== 201 ||
      typeof data?.client_id !== "string" ||
      !CLIENT_ID.test(data.client_id)
    ) {
      const code = errorCode(data?.error);
      throw new Error(
        code
          ? `PostHog refused to register this app (${code}).`
          : "PostHog refused to register this app.",
      );
    }
    stored = { ...stored, clients: { ...stored.clients, [region]: data.client_id } };
    await persist();
    return data.client_id;
  }

  function forgetClient(region: PosthogRegion) {
    const { [region]: _dropped, ...rest } = stored.clients;
    stored = { ...stored, clients: rest };
  }

  async function revokeOld(session: Session, clientId: string) {
    const meta = await discover(session.region).catch(() => null);
    if (meta) await revoke(meta, clientId, [[session.refreshToken, "refresh_token"]]);
  }

  // Best effort: a failure to revoke never holds up a sign-out.
  async function revoke(
    meta: Metadata,
    clientId: string,
    tokens: readonly (readonly [string, "refresh_token" | "access_token"])[],
  ) {
    const endpoint = meta.revocation;
    if (!endpoint) return;
    await Promise.allSettled(
      tokens.map(([token, hint]) =>
        form(endpoint, { token, token_type_hint: hint, client_id: clientId }),
      ),
    );
  }

  async function dropSession() {
    access = undefined;
    const { session: _dropped, ...rest } = stored;
    stored = rest as Stored;
    await persist();
  }

  async function form(url: string, fields: Record<string, string>, signal?: AbortSignal) {
    const response = await request(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(fields),
      ...(signal ? { signal } : {}),
    });
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return { response, data };
  }

  function readTokens(data: Record<string, unknown> | null) {
    const token = data?.access_token;
    const expiresIn = data?.expires_in;
    if (
      typeof token !== "string" ||
      !token ||
      (data?.token_type !== undefined && String(data.token_type).toLowerCase() !== "bearer")
    ) {
      return null;
    }
    return {
      access: token,
      refresh:
        typeof data?.refresh_token === "string" && data.refresh_token ? data.refresh_token : null,
      expiresInMs: (typeof expiresIn === "number" && expiresIn > 0 ? expiresIn : 3600) * 1000,
      scope: typeof data?.scope === "string" ? data.scope : "",
    };
  }

  async function refresh(): Promise<PosthogBearer | null> {
    const session = stored.session;
    if (!session) return null;
    const meta = await discover(session.region);
    const clientId = deps.configuredClients?.()[session.region] ?? stored.clients[session.region];
    if (!clientId) {
      await dropSession();
      return null;
    }
    const { response, data } = await form(meta.token, {
      grant_type: "refresh_token",
      refresh_token: session.refreshToken,
      client_id: clientId,
    });
    if (stored.session !== session) {
      // Signed out, or signed in again, while PostHog was answering. That session is gone for good: do
      // not write it back or end the new one, and hand back whatever PostHog just issued for it.
      const issued = response.ok ? readTokens(data) : null;
      if (issued)
        await revoke(meta, clientId, [
          ...(issued.refresh ? [[issued.refresh, "refresh_token"] as const] : []),
          [issued.access, "access_token"] as const,
        ]);
      return null;
    }
    if (response.status === 400 || response.status === 401) {
      // PostHog ended the session or forgot this client. Either way, sign in again.
      if (errorCode(data?.error) === "invalid_client") forgetClient(session.region);
      await dropSession();
      lastError = "Your PostHog session ended. Sign in again.";
      return null;
    }
    const tokens = response.ok ? readTokens(data) : null;
    if (!tokens) throw new PosthogUnavailableError("PostHog could not refresh the session.");
    access = { token: tokens.access, expiresAt: now() + tokens.expiresInMs };
    if (tokens.refresh && tokens.refresh !== session.refreshToken) {
      stored = { ...stored, session: { ...session, refreshToken: tokens.refresh } };
      await persist();
    }
    return { region: session.region, host: regions[session.region], token: tokens.access };
  }

  function listen(state: string, signal: AbortSignal) {
    return new Promise<{ port: number; code: Promise<string> }>((resolve, reject) => {
      let settle!: { ok: (code: string) => void; fail: (error: Error) => void };
      const code = new Promise<string>((ok, fail) => {
        settle = { ok, fail };
      });
      code.catch(() => undefined);
      const server = NodeHttp.createServer((req, res) => {
        const port = (server.address() as { port: number }).port;
        const reply = (status: number, text: string) => {
          res.writeHead(status, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(
            `<!doctype html><meta charset="utf-8"><title>${posthogClientName}</title><body style="font:15px system-ui;margin:3rem auto;max-width:28rem"><p>${text}</p>`,
          );
        };
        // A page in a browser can aim at 127.0.0.1 with a rebinding host name. Only our own socket name passes.
        if (req.headers.host !== `127.0.0.1:${port}`) return reply(403, "Not allowed.");
        const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
        if (url.pathname !== CALLBACK_PATH) return reply(404, "Not found.");
        if (req.method !== "GET") return reply(405, "Not allowed.");
        const got = url.searchParams.get("state");
        // A stranger without the state cannot end the wait, so it stays open for the real redirect.
        if (!got || !sameString(got, state)) return reply(400, "This sign-in link is not valid.");
        const error = url.searchParams.get("error");
        const authorizationCode = url.searchParams.get("code");
        if (error || !authorizationCode) {
          reply(200, "Sign-in was not completed. You can close this tab.");
          settle.fail(
            new Error(`PostHog sign-in did not finish (${errorCode(error) ?? "no_code"}).`),
          );
        } else {
          reply(200, `Signed in. You can close this tab and return to ${posthogClientName}.`);
          settle.ok(authorizationCode);
        }
        close();
      });
      function close() {
        clearTimeout(timer);
        server.close();
        server.closeAllConnections();
      }
      const timer = setTimeout(() => {
        settle.fail(new Error("Sign-in took too long. Try again."));
        close();
      }, callbackTimeoutMs);
      signal.addEventListener(
        "abort",
        () => {
          settle.fail(new Error("Sign-in was cancelled."));
          close();
        },
        { once: true },
      );
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        resolve({ port: (server.address() as { port: number }).port, code });
      });
    });
  }

  async function finish(
    region: PosthogRegion,
    meta: Metadata,
    clientId: string,
    verifier: string,
    redirectUri: string,
    code: Promise<string>,
    flow: AbortController,
  ) {
    try {
      const authorizationCode = await code;
      const { response, data } = await form(
        meta.token,
        {
          grant_type: "authorization_code",
          code: authorizationCode,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
        },
        flow.signal,
      );
      if (errorCode(data?.error) === "invalid_client") {
        // The remembered registration is gone. The next attempt registers again.
        forgetClient(region);
        await persist();
      }
      const tokens = response.ok ? readTokens(data) : null;
      if (!tokens?.refresh) {
        throw new Error(
          `PostHog did not complete sign-in${errorCode(data?.error) ? ` (${errorCode(data?.error)})` : ""}.`,
        );
      }
      const granted = new Set(tokens.scope.split(/\s+/));
      if (!posthogGrantsRead(granted, "dashboard") || !posthogGrantsRead(granted, "user")) {
        // Without these the dashboard cannot load. Give the grant back instead of keeping it.
        if (meta.revocation) {
          await form(meta.revocation, {
            token: tokens.refresh,
            token_type_hint: "refresh_token",
            client_id: clientId,
          }).catch(() => undefined);
        }
        throw new Error("PostHog did not grant read access to dashboards.");
      }
      access = { token: tokens.access, expiresAt: now() + tokens.expiresInMs };
      stored = {
        ...stored,
        session: {
          region,
          refreshToken: tokens.refresh,
          scope: tokens.scope,
          requested: requestedScope,
        },
      };
      lastError = null;
      await persist();
    } catch (cause) {
      lastError = cause instanceof Error ? cause.message : "PostHog sign-in did not finish.";
    } finally {
      if (pending?.abort === flow) pending = undefined;
    }
  }

  return {
    async status() {
      await ready;
      return {
        signedIn: stored.session?.region ?? null,
        pending: pending?.region ?? null,
        error: stored.session || pending ? null : lastError,
      };
    },

    async start(input) {
      const region = parsePosthogRegion(input);
      await ready;
      if (stored.session) throw new Error("Already signed in to PostHog. Sign out first.");
      pending?.abort.abort();
      const flow = new AbortController();
      pending = { region, abort: flow };
      lastError = null;
      try {
        const meta = await discover(region);
        const clientId = await clientFor(region, meta);
        const state = base64url(NodeCrypto.randomBytes(32));
        const verifier = base64url(NodeCrypto.randomBytes(32));
        const challenge = base64url(NodeCrypto.createHash("sha256").update(verifier).digest());
        const { port, code } = await listen(state, flow.signal);
        const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
        const url = new URL(meta.authorization);
        url.search = new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: redirectUri,
          code_challenge: challenge,
          code_challenge_method: "S256",
          scope: requestedScope,
          state,
        }).toString();
        if (!(await deps.openExternal(url.href))) {
          flow.abort();
          throw new Error("The system browser could not be opened.");
        }
        void finish(region, meta, clientId, verifier, redirectUri, code, flow);
      } catch (cause) {
        if (pending?.abort === flow) pending = undefined;
        throw cause;
      }
    },

    cancel() {
      pending?.abort.abort();
      pending = undefined;
    },

    async logout() {
      await ready;
      pending?.abort.abort();
      pending = undefined;
      refreshing = undefined;
      lastError = null;
      const session = stored.session;
      const token = access?.token;
      await dropSession();
      if (!session) return;
      // Local sign-out is already done. Revoking is best effort and must not hold it up.
      const meta = await discover(session.region).catch(() => null);
      const clientId = deps.configuredClients?.()[session.region] ?? stored.clients[session.region];
      if (!meta || !clientId) return;
      await revoke(meta, clientId, [
        [session.refreshToken, "refresh_token"],
        ...(token ? [[token, "access_token"] as const] : []),
      ]);
    },

    async bearer(options) {
      await ready;
      const session = stored.session;
      if (!session) return null;
      if (!options?.force && access && access.expiresAt - now() > SKEW_MS) {
        return { region: session.region, host: regions[session.region], token: access.token };
      }
      if (!refreshing) {
        const flight: Promise<PosthogBearer | null> = refresh().finally(() => {
          if (refreshing === flight) refreshing = undefined;
        });
        refreshing = flight;
      }
      return refreshing;
    },

    async available() {
      await ready;
      const configured = deps.configuredClients?.() ?? {};
      for (const region of ["us", "eu"] as const) {
        try {
          const meta = await discover(region);
          if (
            configured[region] ||
            stored.clients[region] ||
            (meta.registration && meta.publicClients)
          ) {
            return true;
          }
        } catch {
          // Try the other region.
        }
      }
      return false;
    },

    close() {
      pending?.abort.abort();
      pending = undefined;
    },
  };
}
