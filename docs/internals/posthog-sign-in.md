# PostHog sign-in

The PostHog Store app draws PostHog's own web UI from a pinned source build. This page covers how
that UI signs in to PostHog Cloud without a first-party client, a stored company secret or a token in
the page.

## What PostHog allows (checked against the pinned upstream source and both regions' metadata)

- Both `us.posthog.com` and `eu.posthog.com` advertise `/oauth/register/`, S256 only, and
  `token_endpoint_auth_method: none` public clients.
- Registration is unauthenticated (RFC 7591) and not limited to MCP clients. A self-registered
  client is stored with the scopes it declares as its ceiling. The `*` wildcard is never granted to a
  self-registered client, and privileged scopes are stripped.
- `http://127.0.0.1/<path>` is a valid redirect, and any port matches it (RFC 8252).
- The bearer is checked by scope on `/api/*`. No MCP-only audience check was found.
- A self-registered client's access token lives 7 days and its refresh token is not rotated, and
  the refresh response may omit it. Revoking the refresh token ends the whole connection.
- Self-registered apps show an "unverified application" notice on the consent screen. Verification
  is optional and PostHog's own recommendation for a branded app is a client id metadata document
  (CIMD), which needs a page we host.
- PostHog's two first-party client ids are never used. A test fails if either appears in a patch.

## How it works

1. **Registration.** When a person picks a region, the main process registers this install as
   "Agent-Native Desktop": a public client, `http://127.0.0.1/oauth/callback`, authorization code and
   refresh token grants, and the scope list in `PosthogAuth.ts`. The client id is not a
   secret and is remembered per region. If a client id is configured (see below), nothing is
   registered.
2. **Sign-in.** The main process opens the authorize URL in the system browser with PKCE S256 and a
   random state, and waits on a one-shot listener bound to `127.0.0.1`. It checks the Host header
   and the state, ignores strangers, and closes after the first valid callback or five minutes.
   The token exchange runs in the main process.
3. **Tokens.** The refresh token is encrypted with the OS (`safeStorage`) in the launcher cache. If
   the OS cannot encrypt, nothing is written and the sign-in lasts until the app quits. The access
   token stays in memory. Refresh is single-flight, rotates the stored token, and keeps the session
   on a network failure. A rejected refresh ends the session.
4. **Page.** The page is told only which region is signed in. Its `/api/*` calls go to the shell,
   which proxies them to that region with the bearer. The page's own `Authorization` and cookies are
   dropped, redirects are followed only inside the region's `/api/`, and only GET, HEAD and POST pass.
   Sign-in, cancel and sign-out also need a marker header.
5. **Sign-out.** The local session is removed first, then both tokens are revoked. Removing the app
   signs out too. The public client registration is kept so the next sign-in does not register again.

The renderer talks only to the shell, so the Content Security Policy no longer lists the PostHog
hosts, and the region is limited to the two fixed hosts in `PosthogAuth.ts`. A sign-out during a
refresh wins: the refresh's answer is not written back and what it issued is revoked.

**What keeps other apps out.** Measured in Electron 44 with the launcher's scheme privileges: a
protocol handler receives no `Origin`, `Referer` or `Sec-Fetch-*`, and a cross-origin `fetch` of a
custom-scheme URL is readable without CORS headers, from another guest, from a page loaded over http
and from a worker. A header check or a CSP on the PostHog frame therefore cannot protect the
shell: any other context can call it. What the browser process does know is which frame made a
request. `webRequest` reports it, and a page cannot change it.

So the shell refuses by default. The main window's single `onBeforeSendHeaders` listener
(`RemoteRequestHeaders.ts`, which Electron allows only once per session) adds a per-run secret from
`PosthogRequestGate.ts` to a request to the PostHog host only when it comes from a frame of that
host in the main window, and removes any copy of the header the page supplied. `PosthogHost.ts`
serves the data routes, the sign-in routes and the config script only to a request that carries the
secret. The secret lives in the main process, never in a page, a response or the request to PostHog.
Everything else gets 403, including a frame that forges the header name and, as a consequence, a
worker, which `webRequest` does not see. The page's own `/api` calls come from its main thread. If
the listener is missing, the PostHog page cannot sign in at all.

Anything that can run script inside the PostHog page itself, including a mod, can still read what
the signed-in project returns. It cannot read a token.

## Claude and Codex use the same sign-in

PostHog's MCP server (`mcp.posthog.com`, `mcp-eu.posthog.com`) takes the same OAuth bearer as the
API: it introspects the token against PostHog and hides the tools whose scopes the token lacks. It
has no audience binding in its source, so Desktop's bearer works there without a second sign-in.

- `PosthogMcpProxy.ts` listens on `127.0.0.1` (random port, per-run secret in the path), adds the
  bearer from `PosthogAuth.bearer()`, retries once with a forced refresh on a 401, and streams the
  answer back. The caller's own `Authorization` is dropped. It writes its URL to
  `posthog-mcp.json` in the state directory and removes it on exit.
- The backend (`PosthogMcpEndpoint.ts`) reads that file and asks `/status`. Only when Desktop is
  signed in does it register a `posthog` server for Claude (`mcpServers`) and Codex
  (`mcp_servers.posthog`) at the start of each turn. Signed out, nothing is added and the
  provider's own PostHog sign-in works as before. Signing in takes effect on the next turn.
- Claude stops announcing "PostHog tools need a sign-in" for a plugin PostHog server while Desktop
  covers it.
- No token reaches a provider process, a config value or a log.

Tools that need a scope outside the list above (feature flags, experiments, surveys) stay hidden
until that scope is added and the person signs in again. Not verified against a real account.

## Scopes

Read and write, because PostHog here is a working app: adding a chart to a dashboard, saving an
insight and switching dark mode all change data. PostHog treats `x:write` as also allowing
`x:read`, so each object is requested once.

- Write: every product object the app's tabs call: the core analytics objects (`user`, `dashboard`, `insight`, `insight_variable`, `event_definition`, `property_definition`, `action`, `cohort`, `annotation`, `group`, `person`, `file_system`, `file_system_shortcut`, `health_issue`) and the product areas (`conversation`, `session_recording`, `session_recording_playlist`, `error_tracking`, `feature_flag`, `experiment`, `survey`, `early_access_feature`, `notebook`, `alert`, `hog_function`, `warehouse_table`, `warehouse_view`, `external_data_source`, `export`, `batch_export`, `endpoint`, `subscription`, `logs`, `llm_analytics`, `web_analytics` and more, see `posthogScopes`).
- Read: `organization`, `project`, `query`, `activity_log`, `plugin`, `event`, `ingestion_warning`, `element` and `uploaded_media`. `query` has no write scope upstream, so running and
  cancelling a query need only `query:read`.

`file_system`, `group` and `health_issue` load the app shell (the Files sidebar, group names and the
status banner). Without `file_system:read` the sidebar raises unhandled errors. `user:write` is what
lets `PATCH /api/users/@me/` save settings such as dark mode. Billing, organization members, access control and internal scopes stay out,
and so does the `*` wildcard. The list was taken from PostHog's OpenAPI schema (`/api/schema/`): registration silently drops a name PostHog does not know, so a typo fails quietly. Add a scope only after a request for it returns 403 on a real
dashboard, and re-authorize, because scopes do not change on refresh. The list was checked against
a fake that enforces scopes per viewset and method, not against PostHog.

A saved sign-in records the scope list it asked for. When that differs from the current list (an app update added scopes), the main process drops the session and the stale registration, revokes the old refresh token, and the page shows the sign-in screen with "PostHog needs new permissions. Sign in again." One click reconnects with the full list.

The host proxy forwards `GET`, `HEAD`, `POST`, `PATCH`, `PUT` and `DELETE` to the signed-in
region's `/api/`. It does not decide what may change: PostHog does, from the granted scopes. Any
other method gets 405, and `/uploaded_media/` stays read-only.

## If registration is refused

Set a client id the organization registered itself and nothing else changes:

- `AGENT_NATIVE_POSTHOG_CLIENT_ID_US` and `AGENT_NATIVE_POSTHOG_CLIENT_ID_EU` (each optional).
- Register it in each region as a public OAuth application: client type public, no client secret,
  authorization grant authorization-code (PKCE S256 required), redirect URI exactly
  `http://127.0.0.1/oauth/callback`, scopes exactly the list in `PosthogAuth.ts`, owned by an
  organization the company controls.
- A CIMD client id (an https URL) is also accepted. Its document must list the same redirect URI.

When no region accepts new apps and no client id is set, the Store refuses to start the source
build, so nobody downloads a large tree for a sign-in that cannot work.

## Verified

`PosthogSignIn.test.ts` runs the whole flow against a fake region and a real loopback listener,
including a restart, forced refresh, revocation and the request guards. The real pinned frontend
(`91bf421c`, both base patches) was also built and driven in Chromium against the same fake region,
which enforces scopes: the sign-in screen, the system-browser hand-off, the loopback callback, a
signed-in app shell and a dashboard with a chart tile drawn from proxied API calls (6 query POSTs),
a reload without a second browser, and sign-out. No token was in the page's storage, cookies or DOM.
An isolated Electron 44 run (empty profile, loopback server, synthetic upstream) loaded the real
gate, host and header listener with the launcher's scheme privileges. The PostHog frame, with and
without an opaque origin, reached every route including POST. Other guests, a guest with no CSP, an
http page and a worker got 403, and the main window's Origin stripping on remote requests still
applied.

Not verified: a real PostHog account in either region, PostHog's real scope checks and consent
screen, the packaged app's protocol handler and system browser hand-off end to end, and the real
data a dashboard returns.

An edition built before this change keeps its old frontend, which cannot sign in. Remove PostHog from
the Store and get it again.
