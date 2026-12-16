# Product analytics

The server owns analytics delivery, opt-out, and identity for every connected client. Clients never
load the PostHog browser SDK, PostHog person profiles stay disabled, and visiting hosted web without
an authenticated connection does not count as product use.

## Identity

- **`distinct_id` is the install id.** Both are the hash of a random id persisted in the state
  directory. Events carry it under both names because older builds derived `distinct_id` from the
  Codex or Claude sign-in files, so the ingest side counts installs by `installId`.
- **Identity never comes from a provider.** Do not read a provider's sign-in files or derive an id
  or owner from a user's OpenAI, Claude, or other provider account, even hashed: users did not sign
  in to those to be identified by T3 Code.
- **Resolve owners at query time.** `install.owner_observed` links installs to owners (Connect
  account, client device). Two Connect accounts are never merged as one person.
- **Hash everywhere with [one helper](../../packages/shared/src/telemetryId.ts).** Clients and
  servers hash with the same SHA-256 helper so IDs correlate; the server accepts only hashes from
  clients.

## Attribution boundaries

- Client dimensions (`surface`, etc.) belong to the event's WebSocket connection, never a
  server-global "current client". Keep client and server dimensions separate, and leave missing
  client metadata unknown rather than backfilling from server properties.
- Active-use reports count `client.turn.requested` (deduplicated by command ID), not connections
  (T3 Connect sessions renew hourly).

## Collection boundary and delivery

- Payloads stay strictly to product metadata, closed contract enums, and normalized measurements:
  never attach prompts, file paths, credentials, raw provider payloads, device names, conversation
  IDs, or user-named provider instance IDs. Model IDs are reported as the provider used them,
  including custom models; known aliases and routed IDs map to one catalog slug, and a model
  that is a file path reports only its file name.
- The sole exception is opt-in `agent.feedback`, which
  [`FeedbackService`](../../apps/server/src/feedback/FeedbackService.ts) scrubs of paths, private
  values, and secret-shaped strings, and only attaches bounded conversation traces when the user
  explicitly previews and sends them. Reports without a preview carry only categories. Each destination receives each report in its own request with a fresh event ID and no installation ID, session linkage or host properties.
- Delivery ([`AnalyticsService.ts`](../../apps/server/src/telemetry/AnalyticsService.ts)) fans each
  event out independently to Agent-Native Analytics (`analytics.agent-native.com/track`) and, when
  configured via env or build-time defines, Builder's production PostHog (`AGENT_NATIVE_POSTHOG_API_KEY`
  / `AGENT_NATIVE_POSTHOG_HOST`) and Amplitude (`AGENT_NATIVE_AMPLITUDE_API_KEY` /
  `AGENT_NATIVE_AMPLITUDE_ENDPOINT`). Each sink retries failed batches independently with backoff and
  idempotent event IDs (`eventId` / `$insert_id` / `insert_id`), and drops a batch after bounded retries
  so one sink failing never blocks or duplicates events to another.
- Client product events (onboarding, app installs/opens, mod installs/toggles, and sanitized renderer
  errors) flow through the typed `telemetry.track` WebSocket RPC (`packages/contracts/src/telemetry.ts`)
  so the server enforces closed event names, opt-out, identity, and multi-sink delivery.
- Dev-runner servers and CI smoke tests disable telemetry (and relay tracing) by default so they do
  not inflate install counts; set `T3CODE_TELEMETRY_ENABLED=true` to test locally.

## Filtering Desktop from the public apps, page views, and active users

- **Filter.** Every event on every sink carries `product` and `app_name` set to
  `agent-native-desktop` (the public apps send `app_name` such as `clips` or `mail`), plus
  `app_surface` (`desktop` for the Electron renderer; the server's own events fall back to
  `desktop`, or `cli` outside desktop mode) and, for a connection, `client_platform`
  (`electron`, `web`, `mobile`, the public apps' name for it). `client_platform` alone does not
  separate Desktop from public apps that run inside the shell; use `product`.
- **Page views.** The renderer sends one `pageview` per screen (route template such as
  `/settings/providers`, never a resolved path or thread id, plus `appId` when a workspace app
  is open). PostHog receives it as `$pageview` with `$pathname`, `$current_url`
  (`agent-native-desktop://app/<route>`) and `$host`, so its web analytics views work; the other
  sinks keep the shared `pageview` name. `app_entered` goes out once per launch, like the public apps.
- **Active users.** `distinct_id` is the stable per-install id, and PostHog person profiles stay
  off, so daily, weekly and monthly active installs and retention count distinct installs from
  `app_entered`, `pageview` or `server.boot.heartbeat`. Users stay anonymous until an account exists.
- **Chats with apps.** `desktop.app.chat_sent` (`appId` only, never the prompt) counts a message
  sent while a workspace app is open. Provider use is `provider.turn.completed` and
  `provider.request.completed`; onboarding provider choice is `onboarding.plan_selected`
  (`plan` is `chatgpt`, `claude`, `builder` or `more_providers`).
- **Keys.** Release and team-DMG builds read `AGENT_NATIVE_POSTHOG_API_KEY` and
  `AGENT_NATIVE_AMPLITUDE_API_KEY` from repository secrets at build time. Without them that sink
  stays off and the others carry on.
