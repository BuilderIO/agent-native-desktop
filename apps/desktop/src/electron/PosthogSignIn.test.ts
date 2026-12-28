// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Real loopback sockets, a temporary launcher cache and a real hash for PKCE.
// Synthetic end to end: a fake PostHog region (metadata, registration, authorize, token, refresh,
// revoke and a scope-checked API) stands in for the cloud. Nothing here reaches the real service.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createLauncherPackages } from "./LauncherPackages.ts";
import {
  createPosthogAuth,
  posthogScopes,
  type PosthogAuth,
  type PosthogSecretStore,
} from "./PosthogAuth.ts";
import { createPosthogHost } from "./PosthogHost.ts";
import { createPosthogRequestGate, POSTHOG_FRAME_HEADER } from "./PosthogRequestGate.ts";
import { createPosthogSecretStore } from "./PosthogSecretStore.ts";

const US = "https://us.posthog.com";
const EU = "https://eu.posthog.com";
const origin = "t3code-dev://app";
const guest = new URL(origin).protocol + "//posthog.artcraft.invalid";

interface Grant {
  readonly clientId: string;
  readonly challenge: string;
  readonly redirectUri: string;
  readonly scope: string[];
}

// The region as PostHog documents it: public clients that register themselves, S256 only, any port
// on a registered 127.0.0.1 redirect, scopes clamped to what the client registered, no wildcard.
function fakeRegion(host: string, options: { registration?: boolean } = {}) {
  const clients = new Map<string, { redirect: string; scope: string[] }>();
  const grants = new Map<string, Grant>();
  const access = new Map<string, { scope: string[]; client: string; expires: number }>();
  const refresh = new Map<string, { scope: string[]; client: string }>();
  const log = {
    registrations: [] as Record<string, unknown>[],
    tokenForms: [] as URLSearchParams[],
    revoked: [] as string[],
    apiAuthorizations: [] as (string | null)[],
    apiCookies: [] as (string | null)[],
    apiBodies: [] as string[],
    apiMethods: [] as string[],
    apiHeaderNames: [] as string[],
    forbidden: [] as string[],
  };
  const state = {
    clock: 1_000_000,
    expiresIn: 3600,
    refreshFails: false,
    rotate: true,
    serial: 0,
    // Holds the token endpoint's answer to a refresh until released, to sign out while it is in flight.
    hold: undefined as Promise<void> | undefined,
  };
  const token = (kind: string) =>
    `${kind}-${++state.serial}-${NodeCrypto.randomBytes(12).toString("hex")}`;

  const metadata = {
    issuer: host,
    authorization_endpoint: `${host}/oauth/authorize/`,
    token_endpoint: `${host}/oauth/token/`,
    revocation_endpoint: `${host}/oauth/revoke/`,
    ...(options.registration === false ? {} : { registration_endpoint: `${host}/oauth/register/` }),
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
  };

  function issue(client: string, scope: string[]) {
    const accessToken = token("access");
    const refreshToken = token("refresh");
    access.set(accessToken, { scope, client, expires: state.clock + state.expiresIn * 1000 });
    refresh.set(refreshToken, { scope, client });
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "Bearer",
      expires_in: state.expiresIn,
      scope: scope.join(" "),
    };
  }

  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...headers },
    });

  async function handle(input: URL, init: RequestInit = {}): Promise<Response> {
    const request = new Request(input, init);
    const path = input.pathname;
    if (path === "/.well-known/oauth-authorization-server") return reply(200, metadata);
    if (path === "/oauth/register/") {
      const body = (await request.json()) as Record<string, unknown>;
      log.registrations.push(body);
      const redirect = (body.redirect_uris as string[])[0]!;
      if (!/^http:\/\/127\.0\.0\.1(:\d+)?\//.test(redirect)) {
        return reply(400, { error: "invalid_redirect_uri" });
      }
      // Never a wildcard: anything outside the real scope list is stripped, and nothing left is refused.
      const scope = String(body.scope ?? "")
        .split(" ")
        .filter((entry) => posthogScopes.includes(entry as never) || /:(read|write)$/.test(entry));
      if (scope.length === 0) return reply(400, { error: "invalid_client_metadata" });
      const clientId = `dcr${NodeCrypto.randomBytes(15).toString("hex")}`;
      clients.set(clientId, { redirect, scope });
      return reply(201, { client_id: clientId, redirect_uris: [redirect], scope: scope.join(" ") });
    }
    if (path === "/oauth/token/") {
      const form = new URLSearchParams(await request.text());
      log.tokenForms.push(form);
      const client = clients.get(form.get("client_id") ?? "");
      if (!client) return reply(401, { error: "invalid_client" });
      if (form.get("grant_type") === "authorization_code") {
        const grant = grants.get(form.get("code") ?? "");
        grants.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        const challenge = NodeCrypto.createHash("sha256").update(verifier).digest("base64url");
        if (
          !grant ||
          grant.challenge !== challenge ||
          grant.redirectUri !== form.get("redirect_uri")
        ) {
          return reply(400, { error: "invalid_grant" });
        }
        return reply(200, issue(grant.clientId, grant.scope));
      }
      const old = refresh.get(form.get("refresh_token") ?? "");
      await state.hold;
      if (state.refreshFails || !old || old.client !== form.get("client_id")) {
        return reply(400, { error: "invalid_grant" });
      }
      // PostHog does not rotate refresh tokens for self-registered clients, and may leave the field out.
      if (state.rotate) refresh.delete(form.get("refresh_token")!);
      const { refresh_token, ...next } = issue(old.client, old.scope);
      if (!state.rotate) refresh.delete(refresh_token);
      return reply(200, state.rotate ? { ...next, refresh_token } : next);
    }
    if (path === "/oauth/revoke/") {
      const form = new URLSearchParams(await request.text());
      const value = form.get("token") ?? "";
      log.revoked.push(value);
      access.delete(value);
      refresh.delete(value);
      return reply(200, {});
    }
    // The API: a bearer with the right read scope, or a refusal that names what was missing.
    const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    log.apiAuthorizations.push(request.headers.get("authorization"));
    log.apiCookies.push(request.headers.get("cookie"));
    log.apiHeaderNames.push(...request.headers.keys());
    const grant = bearer ? access.get(bearer) : undefined;
    if (!grant || grant.expires <= state.clock)
      return reply(401, { detail: "Invalid access token." });
    // Like PostHog: a change needs the object's write scope, a read takes read or write. A query only
    // ever needs query:read, even to cancel it.
    const object = path.startsWith("/api/users/")
      ? "user"
      : path.includes("/query/")
        ? "query"
        : path.includes("/dashboards")
          ? "dashboard"
          : "project";
    const changes = !["GET", "HEAD"].includes(request.method) && object !== "query";
    const needs = `${object}:${changes ? "write" : "read"}`;
    if (!grant.scope.includes(needs) && (changes || !grant.scope.includes(`${object}:write`))) {
      log.forbidden.push(needs);
      return reply(403, { detail: `missing ${needs}` });
    }
    if (path === "/api/redirect-region/") {
      return new Response(null, { status: 302, headers: { Location: `${EU}/api/users/@me/` } });
    }
    if (path === "/api/redirect-away/") {
      return new Response(null, {
        status: 302,
        headers: { Location: "https://evil.example/steal" },
      });
    }
    log.apiBodies.push(await request.text());
    log.apiMethods.push(request.method);
    return reply(
      200,
      { path, results: [{ id: 1, name: "Pageviews" }] },
      { "Set-Cookie": "sessionid=upstream; Path=/", "X-Region": host },
    );
  }

  // The "browser": checks the authorize request like PostHog would, then follows its redirect.
  async function browse(authorizeUrl: string, options: { wrongStateFirst?: boolean } = {}) {
    const url = new URL(authorizeUrl);
    expect(url.origin + url.pathname).toBe(`${host}/oauth/authorize/`);
    const query = url.searchParams;
    const client = clients.get(query.get("client_id") ?? "");
    expect(client, "authorize named a registered client").toBeTruthy();
    expect(query.get("response_type")).toBe("code");
    expect(query.get("code_challenge_method")).toBe("S256");
    const redirectUri = query.get("redirect_uri")!;
    expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
    const requested = query.get("scope")!.split(" ");
    expect(requested).not.toContain("*");
    const scope = requested.filter((entry) => client!.scope.includes(entry));
    const code = `code-${NodeCrypto.randomBytes(8).toString("hex")}`;
    grants.set(code, {
      clientId: query.get("client_id")!,
      challenge: query.get("code_challenge")!,
      redirectUri,
      scope,
    });
    const callback = new URL(redirectUri);
    if (options.wrongStateFirst) {
      callback.search = new URLSearchParams({ code: "stolen", state: "not-the-state" }).toString();
      expect((await fetch(callback)).status).toBe(400);
      // A page that rebinds a hostname to 127.0.0.1 sends another Host. The callback refuses it.
      const rebound = await new Promise<number>((resolve) => {
        NodeHttp.get(
          {
            host: "127.0.0.1",
            port: callback.port,
            path: "/oauth/callback",
            headers: { Host: "evil.example" },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          },
        );
      });
      expect(rebound).toBe(403);
    }
    callback.search = new URLSearchParams({ code, state: query.get("state")! }).toString();
    const response = await fetch(callback);
    expect(await response.clone().text()).toContain("Signed in.");
    return response;
  }

  return { host, handle, browse, log, state, clients, access, refresh, metadata };
}

type Region = ReturnType<typeof fakeRegion>;

function memoryStore(
  options: { persistent?: boolean } = {},
): PosthogSecretStore & { value: string | null; writes: number } {
  const store = {
    persistent: options.persistent ?? true,
    value: null as string | null,
    writes: 0,
    async load() {
      return store.value;
    },
    async save(value: string) {
      store.writes += 1;
      store.value = value;
    },
    async clear() {
      store.value = null;
    },
  };
  return store;
}

function setup(
  regions: { us: Region; eu?: Region },
  store = memoryStore(),
  clients: () => { us?: string; eu?: string } = () => ({}),
) {
  const eu = regions.eu ?? fakeRegion(EU);
  const hosts = { [US]: regions.us, [EU]: eu } as Record<string, Region>;
  const opened: string[] = [];
  const browsing: Promise<unknown>[] = [];
  const auth = createPosthogAuth({
    store,
    configuredClients: clients,
    now: () => regions.us.state.clock,
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      const region = hosts[url.origin];
      if (!region) throw new Error(`unexpected network request to ${url.origin}`);
      return region.handle(url, init);
    }) as typeof fetch,
    openExternal: async (url) => {
      opened.push(url);
      const region = hosts[new URL(url).origin]!;
      browsing.push(region.browse(url, { wrongStateFirst: opened.length === 1 }));
      return true;
    },
  });
  return { auth, store, opened, eu, settle: () => Promise.all(browsing) };
}

async function signIn(
  auth: PosthogAuth,
  settle: () => Promise<unknown>,
  region: "us" | "eu" = "us",
) {
  await auth.start(region);
  await settle();
  // The token exchange finishes in the background after the browser reaches the callback.
  await vi.waitFor(async () => expect((await auth.status()).signedIn).toBe(region));
}

const closers: (() => void)[] = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});

describe("PostHog independent sign-in", () => {
  it("registers a read and write public client, signs in by loopback PKCE and keeps tokens out of the store's plain view", async () => {
    const us = fakeRegion(US);
    const { auth, store, opened, settle } = setup({ us });
    closers.push(() => auth.close());

    await signIn(auth, settle);

    expect(us.log.registrations).toHaveLength(1);
    const registration = us.log.registrations[0]!;
    expect(registration).toMatchObject({
      client_name: "Agent-Native Desktop",
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      redirect_uris: ["http://127.0.0.1/oauth/callback"],
    });
    const scopes = String(registration.scope).split(" ");
    expect(scopes).toEqual([...posthogScopes]);
    // Never read-only: adding a chart to a dashboard and switching dark mode both write.
    expect(scopes).toEqual(
      expect.arrayContaining([
        "dashboard:write",
        "insight:write",
        "user:write",
        "person:write",
        "query:read",
        "conversation:write",
        "session_recording:write",
        "session_recording_playlist:write",
        "error_tracking:write",
        "feature_flag:write",
      ]),
    );
    expect(scopes).not.toContain("*");
    expect(opened[0]).toContain("code_challenge_method=S256");

    const exchange = us.log.tokenForms[0]!;
    expect(exchange.get("grant_type")).toBe("authorization_code");
    expect(exchange.get("client_id")).toBe(us.clients.keys().next().value);
    expect(exchange.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const bearer = await auth.bearer();
    expect(bearer?.host).toBe(US);
    // The refresh token is what survives a restart. The access token is never written.
    expect(store.value).toContain('"refreshToken"');
    expect(store.value).not.toContain(bearer!.token);
  });

  it("restores the session after a restart, refreshing with the stored token and reusing the registration", async () => {
    const us = fakeRegion(US);
    const first = setup({ us });
    await signIn(first.auth, first.settle);
    first.auth.close();

    const second = setup({ us }, first.store);
    closers.push(() => second.auth.close());
    expect(await second.auth.status()).toMatchObject({ signedIn: "us" });
    const bearer = await second.auth.bearer();
    expect(bearer?.token).toBeTruthy();
    expect(us.log.registrations).toHaveLength(1);
    expect(us.log.tokenForms.at(-1)?.get("grant_type")).toBe("refresh_token");
  });

  it("refreshes once for many callers, rotates the refresh token and keeps the session on a network failure", async () => {
    const us = fakeRegion(US);
    const { auth, store, settle } = setup({ us });
    closers.push(() => auth.close());
    await signIn(auth, settle);
    const before = store.value;
    const first = (await auth.bearer())!;
    us.state.clock += 3600 * 1000 - 30_000;
    const [a, b, c] = await Promise.all([auth.bearer(), auth.bearer(), auth.bearer()]);
    expect(
      us.log.tokenForms.filter((form) => form.get("grant_type") === "refresh_token"),
    ).toHaveLength(1);
    expect(a?.token).toBe(b?.token);
    expect(b?.token).toBe(c?.token);
    expect(a?.token).not.toBe(first.token);
    expect(store.value).not.toBe(before);

    us.state.clock += 3600 * 1000;
    const offline = createPosthogAuth({
      store,
      now: () => us.state.clock,
      fetch: (async () => {
        throw new TypeError("offline");
      }) as typeof fetch,
      openExternal: async () => false,
    });
    await expect(offline.bearer()).rejects.toThrow("could not be reached");
    expect(await offline.status()).toMatchObject({ signedIn: "us" });
  });

  it("keeps the stored refresh token when PostHog does not rotate it", async () => {
    const us = fakeRegion(US);
    const { auth, store, settle } = setup({ us });
    closers.push(() => auth.close());
    await signIn(auth, settle);
    const before = store.value;
    us.state.rotate = false;
    for (let round = 0; round < 2; round++) {
      us.state.clock += 3600 * 1000;
      expect((await auth.bearer())?.token).toBeTruthy();
    }
    expect(store.value).toBe(before);
    expect(await auth.status()).toMatchObject({ signedIn: "us" });
  });

  it("signs out when PostHog rejects the refresh token, and forgets the session", async () => {
    const us = fakeRegion(US);
    const { auth, store, settle } = setup({ us });
    closers.push(() => auth.close());
    await signIn(auth, settle);
    us.state.refreshFails = true;
    us.state.clock += 3600 * 1000;
    expect(await auth.bearer()).toBeNull();
    expect(await auth.status()).toMatchObject({ signedIn: null });
    expect(JSON.parse(store.value!).session).toBeUndefined();
  });

  it("asks for a fresh sign-in when the saved grant predates the current scope list, and registers again", async () => {
    const us = fakeRegion(US);
    const first = setup({ us });
    await signIn(first.auth, first.settle);
    first.auth.close();
    const saved = JSON.parse(first.store.value!);
    delete saved.session.requested;
    first.store.value = JSON.stringify(saved);

    const second = setup({ us }, first.store);
    closers.push(() => second.auth.close());
    expect(await second.auth.status()).toMatchObject({
      signedIn: null,
      error: "PostHog needs new permissions. Sign in again.",
    });
    expect(first.store.value).toBeNull();
    await signIn(second.auth, second.settle);
    expect(us.log.registrations).toHaveLength(2);
    expect(JSON.parse(first.store.value!).session.requested).toBe(posthogScopes.join(" "));
  });

  it("logs out locally first and revokes both tokens, keeping only the public client id", async () => {
    const us = fakeRegion(US);
    const { auth, store, settle } = setup({ us });
    closers.push(() => auth.close());
    await signIn(auth, settle);
    const { token } = (await auth.bearer())!;
    const refreshToken = JSON.parse(store.value!).session.refreshToken as string;
    await auth.logout();
    expect(await auth.status()).toMatchObject({ signedIn: null });
    expect(us.log.revoked).toEqual(expect.arrayContaining([token, refreshToken]));
    expect(await auth.bearer()).toBeNull();
    expect(Object.keys(JSON.parse(store.value!).clients)).toEqual(["us"]);
    expect(store.value).not.toContain(refreshToken);
  });

  it("does not bring a session back when a refresh finishes after sign-out, and revokes what it issued", async () => {
    const us = fakeRegion(US);
    const { auth, store, settle } = setup({ us });
    closers.push(() => auth.close());
    await signIn(auth, settle);
    us.state.clock += 3600 * 1000;
    let release!: () => void;
    us.state.hold = new Promise<void>((resolve) => (release = resolve));
    const refreshing = auth.bearer();
    await vi.waitFor(() =>
      expect(
        us.log.tokenForms.filter((form) => form.get("grant_type") === "refresh_token"),
      ).toHaveLength(1),
    );

    await auth.logout();
    release();
    expect(await refreshing).toBeNull();

    expect(await auth.status()).toMatchObject({ signedIn: null });
    expect(await auth.bearer()).toBeNull();
    expect(store.value).not.toContain("session");
    // Everything PostHog issued for the session, including what answered after sign-out, is revoked.
    expect(us.refresh.size).toBe(0);
    expect(us.access.size).toBe(0);
  });

  it("never writes a token when the OS cannot encrypt, and signs in for this run only", async () => {
    const us = fakeRegion(US);
    const store = memoryStore({ persistent: false });
    const { auth, settle } = setup({ us }, store);
    closers.push(() => auth.close());
    await signIn(auth, settle);
    expect(store.writes).toBe(0);
    expect((await auth.bearer())?.token).toBeTruthy();
  });

  it("refuses unknown regions, lookalike metadata and a region that accepts no new apps", async () => {
    const us = fakeRegion(US, { registration: false });
    const { auth } = setup({ us, eu: fakeRegion(EU, { registration: false }) });
    closers.push(() => auth.close());
    await expect(auth.start("evil.example")).rejects.toThrow("US or EU");
    await expect(auth.start("us")).rejects.toThrow("does not accept new sign-in apps");
    expect(await auth.available()).toBe(false);
    expect(us.log.registrations).toHaveLength(0);

    const hijacked = fakeRegion(US);
    (hijacked.metadata as Record<string, unknown>).token_endpoint =
      "https://evil.example/oauth/token/";
    const second = setup({ us: hijacked });
    closers.push(() => second.auth.close());
    await expect(second.auth.start("us")).rejects.toThrow("not available");
    expect(second.opened).toHaveLength(0);
  });

  it("uses an organization-registered client instead of registering this install", async () => {
    const us = fakeRegion(US);
    us.clients.set("org-registered-client-id", {
      redirect: "http://127.0.0.1/oauth/callback",
      scope: [...posthogScopes],
    });
    const { auth, settle } = setup({ us }, memoryStore(), () => ({
      us: "org-registered-client-id",
    }));
    closers.push(() => auth.close());
    await signIn(auth, settle);
    expect(us.log.registrations).toHaveLength(0);
    expect(us.log.tokenForms[0]?.get("client_id")).toBe("org-registered-client-id");
  });

  it("cancels a pending sign-in and frees the loopback port", async () => {
    const us = fakeRegion(US);
    const auth = createPosthogAuth({
      store: memoryStore(),
      now: () => us.state.clock,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
        us.handle(
          new URL(typeof input === "string" || input instanceof URL ? input : input.url),
          init,
        )) as typeof fetch,
      openExternal: async () => true,
    });
    closers.push(() => auth.close());
    await auth.start("us");
    expect(await auth.status()).toMatchObject({ pending: "us" });
    auth.cancel();
    await vi.waitFor(async () => expect((await auth.status()).pending).toBeNull());
  });
});

describe("PostHog behind the launcher", () => {
  async function launch(region: Region, directory: string, store = memoryStore()) {
    const built = setup({ us: region }, store);
    const edition = NodePath.join(directory, "edition");
    await NodeFSP.mkdir(edition, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(edition, "index.html"), "<html>posthog</html>");
    const upstream: string[] = [];
    const gate = createPosthogRequestGate();
    const host = createPosthogHost(built.auth, {
      gate,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
        upstream.push(url.origin);
        return region.handle(url, init);
      }) as typeof fetch,
    });
    const packages = createLauncherPackages(directory, origin, [], Date.now, {
      posthogHost: host,
      resolveEdition: async (id) =>
        id === "posthog" ? { dir: edition, id: "posthog-test" } : undefined,
    });
    closers.push(() => {
      built.auth.close();
      packages.close();
    });
    // What the main window's listener does: names the frame a request came from, and the gate stamps the
    // ones that came from the PostHog frame. `from: undefined` is a request the listener never saw.
    const sendFrom = (from: string | undefined, path: string, init: RequestInit = {}) => {
      const headers = { ...(init.headers as Record<string, string> | undefined) };
      return packages.serve(
        new Request(guest + path, {
          ...init,
          headers:
            from === undefined
              ? headers
              : gate.stamp({ url: guest + path, requestHeaders: headers, frame: { url: from } }),
        }),
      );
    };
    const send = (path: string, init: RequestInit = {}) => sendFrom(guest + "/", path, init);
    const post = (
      action: string,
      body?: unknown,
      headers: Record<string, string> = { "x-agent-native-posthog": "1" },
    ) =>
      send(`/agent-native/posthog/auth/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    return { ...built, packages, send, sendFrom, post, upstream, region, gate };
  }

  it("signs in, proxies the dashboard with the token the page never sees, refreshes, restarts and signs out", async () => {
    await using dir = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "posthog-signin-"),
    );
    const secrets = createPosthogSecretStore(dir.path, {
      available: async () => true,
      encrypt: async (value) => Buffer.from(value).reverse(),
      decrypt: async (value) => Buffer.from(value).reverse().toString(),
    });
    const region = fakeRegion(US);
    const logs = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "info"),
    ];
    const app = await launch(region, dir.path, secrets as never);

    // Signed out: the page is told so, and the API refuses without calling PostHog.
    expect(await (await app.send("/agent-native-config.js")).text()).toContain('"signedIn":null');
    expect((await app.send("/api/users/@me/")).status).toBe(401);
    expect(app.upstream).toEqual([]);

    const seen: string[] = [];
    const record = async (response: Response) => {
      const text = await response.clone().text();
      seen.push(text, JSON.stringify([...response.headers]));
      return response;
    };

    // Sign in through the page's own endpoints.
    expect((await app.post("start", { region: "us" })).status).toBe(200);
    await app.settle();
    await vi.waitFor(async () =>
      expect(await (await app.send("/agent-native/posthog/auth/status")).json()).toMatchObject({
        signedIn: "us",
      }),
    );
    expect(await (await app.send("/agent-native-config.js")).text()).toContain('"signedIn":"us"');

    // The dashboard: the page's own Authorization and cookie never reach PostHog, the real token does.
    const query = await record(
      await app.send("/api/environments/1/query/", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer page-supplied",
          Cookie: "sessionid=page",
          "x-agent-native-posthog": "1",
        },
        body: JSON.stringify({ query: { kind: "HogQLQuery" } }),
      }),
    );
    expect(query.status).toBe(200);
    expect(query.headers.get("set-cookie")).toBeNull();
    expect(query.headers.get("x-region")).toBeNull();
    expect(region.log.apiBodies.at(-1)).toContain("HogQLQuery");
    const token = (await app.auth.bearer())!.token;
    expect(region.log.apiAuthorizations.at(-1)).toBe(`Bearer ${token}`);
    expect(region.log.apiCookies.at(-1)).toBeNull();
    expect((await record(await app.send("/api/environments/1/dashboards/"))).status).toBe(200);
    expect((await record(await app.send("/api/users/@me/"))).status).toBe(200);
    // Every write the app makes goes through with the granted scopes: no 403 from PostHog, no 405 here.
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      for (const path of [
        "/api/users/@me/",
        "/api/projects/1/dashboards/",
        "/api/projects/1/query/abc/",
      ]) {
        const init = {
          method,
          body: JSON.stringify({ theme_mode: "dark" }),
          headers: { "content-type": "application/json" },
        };
        const written = await record(await app.send(path, init));
        expect(written.status, `${method} ${path}`).toBe(200);
      }
    }
    expect(region.log.apiMethods.slice(-12)).toEqual(
      ["POST", "PATCH", "PUT", "DELETE"].flatMap((method) => [method, method, method]),
    );
    expect(region.log.apiBodies.slice(-12).every((body) => body.includes("theme_mode"))).toBe(true);
    expect(region.log.forbidden).toEqual([]);
    expect(app.upstream.every((host) => host === US)).toBe(true);

    // An early 401 refreshes once and replays the request.
    region.access.clear();
    const retried = await record(await app.send("/api/users/@me/"));
    expect(retried.status).toBe(200);

    // Restart: a new launcher reads the encrypted file and signs in again with no browser.
    app.auth.close();
    const restarted = await launch(region, dir.path, secrets as never);
    expect(await (await restarted.send("/agent-native-config.js")).text()).toContain(
      '"signedIn":"us"',
    );
    expect((await record(await restarted.send("/api/users/@me/"))).status).toBe(200);
    expect(restarted.opened).toHaveLength(0);

    // Sign out: revoked at PostHog, gone from disk, API refused again.
    const refreshToken = JSON.parse(
      await Buffer.from(await NodeFSP.readFile(NodePath.join(dir.path, "posthog-oauth.bin")))
        .reverse()
        .toString(),
    ).session.refreshToken as string;
    expect((await restarted.post("logout")).status).toBe(200);
    expect(region.log.revoked).toContain(refreshToken);
    expect((await restarted.send("/api/users/@me/")).status).toBe(401);
    expect(
      await NodeFSP.readFile(NodePath.join(dir.path, "posthog-oauth.bin"), "utf8"),
    ).not.toContain(refreshToken);

    // No token, refresh token or authorization code reached the page or a log.
    for (const secret of [
      token,
      refreshToken,
      ...region.log.tokenForms.map((form) => form.get("code") ?? ""),
    ]) {
      if (!secret) continue;
      expect(seen.join("\n")).not.toContain(secret);
      expect(JSON.stringify(logs.flatMap((log) => log.mock.calls))).not.toContain(secret);
    }
    for (const log of logs) log.mockRestore();
  });

  it("answers only its own region's API, and never lets another origin drive it", async () => {
    await using dir = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "posthog-guard-"),
    );
    const region = fakeRegion(US);
    const app = await launch(region, dir.path);
    await app.post("start", { region: "us" });
    await app.settle();
    await vi.waitFor(async () => expect((await app.auth.status()).signedIn).toBe("us"));

    for (const path of [
      "/api/../oauth/token/",
      "/api/%2e%2e/oauth/token/",
      "/api/a%5c..%5cb/",
      "/oauth/token/",
      "/admin/",
    ]) {
      const response = await app.send(path);
      expect([403, 404, 200], path).toContain(response.status);
      if (response.status === 200) expect(await response.text()).toBe("<html>posthog</html>");
    }
    expect(region.log.apiAuthorizations.filter((value) => value).length).toBe(0);

    // A request without the marker cannot change the session, even from the PostHog frame.
    expect((await app.post("logout", undefined, {})).status).toBe(403);
    expect((await app.post("start", { region: "elsewhere" })).status).toBe(400);
    expect((await app.auth.status()).signedIn).toBe("us");
    // Methods PostHog never uses stay refused, and the media path stays read-only.
    expect((await app.send("/api/users/@me/", { method: "OPTIONS" })).status).toBe(405);
    expect((await app.send("/uploaded_media/a.png", { method: "DELETE" })).status).toBe(405);

    // A redirect off the region, or to the other region, is not followed with the token.
    for (const path of ["/api/redirect-away/", "/api/redirect-region/"]) {
      expect((await app.send(path)).status, path).toBe(503);
    }
    expect(app.upstream.every((host) => host === US)).toBe(true);
    expect(region.log.apiHeaderNames).not.toContain(POSTHOG_FRAME_HEADER);
  });

  it("refuses every route to anything but the PostHog frame", async () => {
    await using dir = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "posthog-gate-"),
    );
    const region = fakeRegion(US);
    const app = await launch(region, dir.path);
    await app.post("start", { region: "us" });
    await app.settle();
    await vi.waitFor(async () => expect((await app.auth.status()).signedIn).toBe("us"));
    const upstreamBefore = app.upstream.length;
    const authorizationsBefore = region.log.apiAuthorizations.length;

    const routes: [string, RequestInit][] = [
      ["/agent-native/posthog/auth/status", {}],
      ["/agent-native/posthog/auth/start", { method: "POST", body: '{"region":"us"}' }],
      ["/agent-native/posthog/auth/cancel", { method: "POST" }],
      ["/agent-native/posthog/auth/logout", { method: "POST" }],
      ["/agent-native-config.js", {}],
      ["/api/users/@me/", {}],
      ["/api/projects/1/query/", { method: "POST", body: "{}" }],
      ["/uploaded_media/a.png", {}],
    ];
    const marker = { "x-agent-native-posthog": "1" };
    const otherGuest = new URL(guest).protocol + "//other.artcraft.invalid/";
    const callers: [string, string | undefined, Record<string, string>][] = [
      // Never seen by the main window's listener: a worker, another session, a preview page.
      ["unseen", undefined, {}],
      // Another app's frame, the app itself, an external page and a frame with no URL.
      ["other guest", otherGuest, {}],
      ["host app", origin + "/", {}],
      ["external page", "https://evil.example/", {}],
      ["blank", "about:blank", {}],
      // The page cannot name itself: a guessed value and the real name with a made-up secret.
      ["forged", undefined, { [POSTHOG_FRAME_HEADER]: "guess" }],
      ["forged from other guest", otherGuest, { [POSTHOG_FRAME_HEADER.toUpperCase()]: "guess" }],
      // Browser-supplied origins prove nothing either.
      ["claimed origin", undefined, { Origin: guest, "Sec-Fetch-Site": "same-origin" }],
    ];
    for (const [path, init] of routes) {
      for (const [who, from, extra] of callers) {
        const response = await app.sendFrom(from, path, {
          ...init,
          headers: { ...marker, ...extra },
        });
        expect(response.status, `${who} ${path}`).toBe(403);
        expect(await response.text(), `${who} ${path}`).not.toContain('signedIn":"us');
      }
    }
    // Nothing was proxied, and the session is untouched.
    expect(app.upstream.length).toBe(upstreamBefore);
    expect(region.log.apiAuthorizations.length).toBe(authorizationsBefore);
    expect((await app.auth.status()).signedIn).toBe("us");

    // The PostHog frame itself still gets all of them, and the secret never leaves for the region.
    expect((await app.send("/agent-native/posthog/auth/status")).status).toBe(200);
    expect(await (await app.send("/agent-native-config.js")).text()).toContain('"signedIn":"us"');
    expect((await app.send("/api/users/@me/")).status).toBe(200);
    expect(region.log.apiHeaderNames).not.toContain(POSTHOG_FRAME_HEADER);
    const stamped = app.gate.stamp({
      url: guest + "/api/users/@me/",
      requestHeaders: { "X-Agent-Native-PostHog-Frame": "guess" },
      frame: { url: guest + "/" },
    });
    expect(
      Object.keys(stamped).filter((name) => name.toLowerCase() === POSTHOG_FRAME_HEADER),
    ).toHaveLength(1);

    // Other guests keep reading their own files; only the PostHog data and account routes are closed.
    expect((await app.sendFrom(otherGuest, "/")).status).toBe(200);
    expect((await app.sendFrom(undefined, "/static/index.js")).status).toBe(404);
  });
});
