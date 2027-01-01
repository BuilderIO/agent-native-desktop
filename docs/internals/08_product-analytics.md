# Product analytics

The server owns analytics delivery, opt-out, and identity for every connected client. Clients send
no events to PostHog themselves: the one exception is the Desktop renderer's session recording
(below), which loads `posthog-js` for replay only. PostHog person profiles stay disabled, and
visiting hosted web without an authenticated connection does not count as product use.

## Consent

Apply the host policy, environment opt-outs and saved telemetry level before delivery. A cached shell environment cannot establish consent while shell discovery is pending. Keep event fields within the selected tier and check the active choice before flushing queued events. The Desktop window sends client events at the lower of its own and the primary host's level: Minimal carries every one except `desktop.error`, which needs Full. Recording requires Full on the client and primary host, plus a separate opt-in.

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
  IDs, or user-named provider instance IDs. Models in the bundled manifest or a vendor's own
  model list report their catalog slug, with aliases and routed IDs mapped to it. Any other model
  ID can name a user, a deployment, or a local file, so it reports only `custom:<driver>`.
- The sole exception is opt-in `agent.feedback`, which
  [`FeedbackService`](../../apps/server/src/feedback/FeedbackService.ts) scrubs of paths, private
  values, and secret-shaped strings, and only attaches bounded conversation traces when the user
  explicitly previews and sends them. Each report is sent under its own id without `installId` or
  host properties, in its own request. The analytics service routes `agent.feedback` to Agent-Native Analytics
  alone and skips delivery if that sink or telemetry is unavailable. Reports sent without a
  preview carry only their categories and the
  closed code of the tool failure they follow. With no install to count, the machine dedupes
  instead: it sends one such report per subject and code a day and keeps repeats local, so a day's
  reports of a problem count machines.
- For `t3_thread_read` rates, use only `mcp.tool.invoked` rows with `batchSize` and sum that field
  by outcome. These are Full counts at the caller. `delivery` distinguishes local and linked reads.
  On `thread_not_found`, `mode` describes the ID form when known. Minimal and inbound peer
  failures have no denominator. A missing shell can also mean the thread was deleted.
- Task outcomes ride on `mcp.tool.invoked` as `taskIntent` and `taskResult`, two closed enums
  chosen by [`TaskOutcome.ts`](../../apps/server/src/telemetry/TaskOutcome.ts) from a tool's own
  structured status (and the app state a mod install returns), never from message text. A tool
  `ok` is not completion: a mod is verified only once the app shows it active, a source edit that
  was saved but not loaded is `saved_not_loaded`, and a generic app action `ok` or a read records
  nothing. The existing `outcome` and `errorCode` are unchanged.
- Two results mark an empty hand, not a failure. `unsupported` is a source edit on an app that has
  no editor (`agent_native_prepare_source`, `app_switch_to_dev_mode`, from the tool's closed
  `reason`). `no_match` is a `store_find_apps` search with words that returned no Store app
  (`taskIntent: store_search`). Direct results are `matched` and related mods are `suggested`.
  Neither establishes that the person installed or liked a mod. Older builds reported only misses.
  A thrown handler is still `failed`. `no_match` is never demand: the
  search words are not read, a rewording may match, and browsing records nothing.
- A declared tool failure reaches the MCP result as its message alone. Its code is only known where
  the handler fails, so [`ToolFailures.ts`](../../apps/server/src/mcp/ToolFailures.ts) carries it
  to `mcp.tool.invoked` and to feedback; reading it from the result reports `unknown`.
  For thread sends, thread reads and HTML previews, group invocation codes beginning with
  `orchestration_error` across releases. Newer senders append the route and stage to the invocation
  code. Feedback retains the original code so the same problem stays deduplicated.
- Delivery ([`AnalyticsService.ts`](../../apps/server/src/telemetry/AnalyticsService.ts)) fans each
  event, except `agent.feedback`, out independently to Agent-Native Analytics (`analytics.agent-native.com/track`) and, when
  configured via env or build-time defines, Builder's production PostHog (`AGENT_NATIVE_POSTHOG_API_KEY`
  / `AGENT_NATIVE_POSTHOG_HOST`) and Amplitude (`AGENT_NATIVE_AMPLITUDE_API_KEY` /
  `AGENT_NATIVE_AMPLITUDE_ENDPOINT`). Each sink retries failed batches independently with backoff and
  idempotent event IDs (`eventId` / `$insert_id` / `insert_id`), and drops a batch after bounded retries
  so one sink failing never blocks or duplicates events to another. The follow-up signal below
  is the exception: it skips the batches and is sent once.
- <a id="follow-up-signal-delivery"></a>**Follow-up signal delivery.** Only team builds send
  `desktop.precision_review.shadow`, so few installs do, and anything it shares with an install's
  identified events can name a person. Earlier builds sent it with a time-ordered ID, a
  millisecond time, the build number and in the next batch, and PostHog stored its IP address and
  city. [`AnalyticsService`](../../apps/server/src/telemetry/AnalyticsService.ts) now does this
  for that event at every sink: a random v4 ID, the UTC day as its time, no app version, `$ip`
  overwritten and `$geoip_disable` for PostHog, and a send of its own after a random 5 minutes to
  2 hours. A failed send loses it.
  - While it waits it is saved, so quitting does not lose it. It is saved once `nextStep` is
    known, up to 30 minutes after the follow-up. A shutdown during that wait finishes it with the
    label it has by then, or the one a full wait gives (`stopped`, `moved_on` or `other`), checks
    usage data again and saves it. All waiting signals share 250 ms for that; the rest are lost,
    as they are in a crash.
    [`WaitingSignals`](../../apps/server/src/telemetry/WaitingSignals.ts) writes one file per
    signal in `userdata/follow-up-signals`. The file holds the random ID, the UTC day and the
    signal's fields, and nothing else. Its name is random and its modification time is set to
    the day; the file system still records when it was created. The next start picks a new
    random delay. At most 64 wait. Files older than 7 days, damaged files and extras are
    deleted unsent.
  - It is sent at most once. The file is removed, and the folder synced, before the send, so a
    crash or a second server on the same folder loses it rather than repeating it.
  - Usage data off deletes the folder: within one background check while running, and at the
    next start when it was turned off while the app was closed. A start that is still waiting
    for the desktop shell's answer keeps the files. Nothing is saved while usage data is off.
  - There is no app version because each team build has its own number, and a coarser label such
    as the week of the build would still single out an install that lags behind. Compare before
    and after a fix by day, or by `modelVersion` for a model change.
  - It is not anonymous to someone who can read the analytics. The
    [labels](#follow-up-signal-labels) and the day narrow it down, and each service records when
    the event arrived, which places the exchange in the two hours or so before, while that app
    was still running. With a handful of installs active, that can narrow it to a few people or
    one. The sender's address is also on the connection itself, and a service's request logs are
    outside what the event can control.
- Client product events (onboarding, app installs/opens, mod installs/toggles, and sanitized renderer
  errors) flow through the typed `telemetry.track` WebSocket RPC (`packages/contracts/src/telemetry.ts`)
  so the server enforces closed event names, opt-out, identity, and multi-sink delivery.
- Dev-runner servers and servers on CI runners disable telemetry (and relay tracing) by default so
  they do not inflate install counts. CI detection is `isCiEnvironment` in
  [`otelEnvironment.ts`](../../packages/shared/src/otelEnvironment.ts). An explicit
  `T3CODE_TELEMETRY_ENABLED=true` overrides both defaults; `DO_NOT_TRACK=1`, `AGENT_NATIVE_TELEMETRY=0`,
  or a managed policy that denies telemetry overrides everything.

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
- **Store browsing.** `desktop.store.viewed` counts a visible Apps & Mods tab (`storeTab`).
  `desktop.store.app_viewed` counts an app page a person opened, with a closed `source`: the
  `featured` rail, a category `highlight`, a `list` row, `search`, `related`, `my_apps`, `chat` (New
  chat or an app chip) or `link`. Only a published Store app sends `appId`; Back sends nothing. Get
  can be clicked without opening the page, so page views do not contain every install.
  `desktop.store.searched` counts a search once typing stops for 1.5 seconds and never carries the
  words. `foundApps` says whether a Store app matched, on Discover and Apps only; it ignores
  community apps and mods. A workspace refresh can repeat a view, so compare distinct installs.
- **Store Get.** `stage=agent_timeout` means the client stopped waiting for a terminal agent turn.
  Count the install separately. A receipt still verified at the deadline gives `desktop.app.installed`,
  a reported installer failure keeps `desktop.app.install_failed` and its category, and missing evidence
  gives `desktop.app.install_unverified`. Keep that last group separate in failure rates. Older
  `install_failed` events with `errorCategory=timeout` can include all three outcomes.
  For `source=store`, a completed turn without a receipt or reported error is also unverified.
  Terminal events summarize one accepted selection. `installAttempts` counts installer calls,
  not agent turns. `installRecovery` records a recovery path, not proof it succeeded. An installed
  event verifies registration, not whether a person used the app or a mod worked after restart.
  Missing fields on earlier clients are unknown. Do not infer retries by joining nearby events.
- **Publish intent.** `desktop.publish_app.clicked` and `desktop.publish_mod.clicked` record a human
  click on Publish app or Publish mod through `trackPublishIntent`
  ([`publishIntent.ts`](../../apps/web/src/lib/publishIntent.ts)). The only property is `source`, a
  closed `PublishIntentEntry`; names, ids, paths, accounts and listing content never ride along. It
  is interest, not a review or publication.
  `desktop.publish_app.completed` and `desktop.publish_mod.completed` (no properties) are sent only after
  the Store confirmed the publication in `publication.ts`: a mod on GitHub with its listing revision, or
  an app repository the Store accepted for review. Clicks, approvals, cancellations, failures and
  private reviews never send them, so clicked versus completed is the publish funnel. The mod sharing
  waitlist event carries only `outcome`; signup emails go to the waitlist endpoint, never analytics.
- **Chats with apps.** `desktop.app.chat_sent` (`appId` only, never the prompt) counts a message
  sent while a workspace app is open. Provider use is `provider.turn.completed` and
  `provider.request.completed`; onboarding provider choice is `onboarding.plan_selected`
  (`plan` is `chatgpt`, `claude`, `builder` or `more_providers`).
- **Tool activity of a request.** `provider.request.completed` reports `toolActivity` as
  `observed`, `none` or `unknown` from stored turn item types only, never text, names or ids.
  `none` is positive evidence of zero, so it needs a request seen from its start, `completed`, and a
  driver in `TOOL_ITEM_COVERED_DRIVERS` (Claude); Codex stays `unknown` until its adapter shows every
  tool call as an item. Items bind by their own run and thread, so a child's or inherited item never
  reaches another request. `none` is not a miss or failure (how-to answers use no tools), and
  `unknown` is not zero. Filter `requestKind=user` for people.
- **Local follow-up review.** On `team-dmg` Desktop builds,
  [PrecisionShadowReview](../../apps/server/src/telemetry/PrecisionShadowReview.ts) checks the
  existing usage analytics setting before reading conversation text, scoring and reporting.
  It keeps bounded, in-memory run markers without text. On an immediate human follow-up it
  checks the prior run in the background for a completed file edit, or for a completed change in a
  Store app and no file edit. It scores eligible English exchanges locally, retains no transcripts,
  and never changes chat or raises alerts.
  A run with a failed command, tool call or file edit now counts too, when the run finished
  normally, at least one real edit (or, for `app_action`, one real app change) went through, and
  the final reply came after the last of them and after the last failed edit or app call. A
  stopped, cancelled, interrupted or unfinished step, a refused or unapproved one, a failed
  approval and a failure whose result reads as a refusal still rule the run out:
  when a refusal cannot be told from an ordinary failure, the run is left out.
  `desktop.precision_review.shadow` is [sent on its own](#follow-up-signal-delivery), with
  product and build-channel metadata. Its fields are `slice` (`file_change` or `app_action`),
  `modelVersion`, `outcome` (`abstain`, `persistent_issue` or `value_mismatch`), `hadFailedStep`
  (`true` when any command, tool call or file edit in the run failed; never which, how many or
  why) and the [labels below](#follow-up-signal-labels). No stable identifiers, text or scores are
  included. Events from before `hadFailedStep` never counted a run with a failed step and do not carry
  the field, so compare across the change with `hadFailedStep` missing or false.
  Keep these estimates separate from confirmed failures.
  `app_action` needs the app tool's own word that something changed: a receipt, or `applied: true`.
  Reading an app and a refused, unapproved or undone change are skipped, and changes from apps that
  return no receipt are missed. A run that also edited files counts once, as `file_change`. **This
  slice is unproven:** the model was tested on Builder chats and made-up tasks, never on real app
  actions, so report it separately from `file_change`.
  When a build bundles `apps/server/precision-model`, that model decides whether to report and
  the [linear classifier](../../apps/server/src/telemetry/PrecisionReviewClassifier.ts) answers
  only when it cannot. `modelVersion` names whichever scored. The model runs in a low-priority
  child process and makes no network request. Swap it with
  [export-precision-model.py](../../apps/server/scripts/export-precision-model.py): training
  must use the same input text and truncation as
  [PrecisionModelInput](../../apps/server/src/telemetry/PrecisionModelInput.ts).
  - Intel Macs keep the linear classifier: `onnxruntime-node` has no library for them, so their
    installer leaves the model out.
  - `nli-deberta-miss-v3` is the bundled model. It replaced `bge-small-miss-v2` after one test, with
    rules set beforehand, on 22,570 new messages from Builder chats that neither model trained on:

    |                                          | v3                   | v2                   |
    | ---------------------------------------- | -------------------- | -------------------- |
    | Missed requests caught, of 7,123         | 2,200 to 2,241 (31%) | 1,745 to 1,759 (25%) |
    | Clear false alarms, of 15,447            | 4                    | 3                    |
    | False alarms with close calls, of 15,447 | 17                   | 18 to 20             |
    - No real Desktop chats were tested. On made-up and public coding chats together, at equal false
      alarms, it caught 13.2 points more than version 2 (8.5 to 18.3). On the public chats alone the
      gain was 8.2 points, and the range just touches zero (-0.1 to 13.3).
    - The paid accounts had been used in earlier tests, though these messages were new.
    - On a processor from around 2015 a check took about 1.3 seconds for a typical message and 2.0
      to 2.3 for the longest. That was a rented server, not a laptop.

  - `bge-small-miss-v2` passed the false-alarm limit set before it was tested, about 1 in 500.
    That is not proof it is better than 1 in 500. On new Builder chats, over five processor
    types and with the final labels that decided the result:

    | Accounts | Limit | v2 false alarms  | v1 false alarms | v2 caught           | v1 caught  |
    | -------- | ----- | ---------------- | --------------- | ------------------- | ---------- |
    | Paid     | 7     | 4 of 3,727       | 2 to 3          | 375 to 381 of 1,440 | 254 to 258 |
    | Free     | 6     | 5 to 6 of 3,211  | 2 to 3          | 463 to 466 of 1,625 | 320 to 323 |
    | Both     |       | 9 to 10 of 6,938 | 4 to 6          | 840 to 847 of 3,065 | 576 to 581 |

    With the first of three judges' labels alone, free accounts are over the limit:

    | Accounts | Limit | v2 false alarms | v1 false alarms | v2 caught           | v1 caught  |
    | -------- | ----- | --------------- | --------------- | ------------------- | ---------- |
    | Paid     | 7     | 5 of 3,739      | 2 to 3          | 375 to 381 of 1,431 | 255 to 259 |
    | Free     | 6     | 7 to 8 of 3,221 | 4 to 5          | 465 to 468 of 1,621 | 321 to 324 |
    - It raises about twice version 1's false alarms (about 10 against 5) and catches about 265
      more misses. The true rate for free accounts could be as high as about 1 in 300.
    - It caught 27% on Builder chats but only about 15% (15 of 98) of short, indirect complaints
      made up for Desktop, with 0 false alarms in 83 (version 1: 1 caught, 0 false alarms). On 50
      longer, blunter made-up complaints it caught 22 or 23, with 0 false alarms in 50 (version 1:
      15 or 16, and 0).
    - The 27% leaves out about one in five messages the app scores, because the test's filter
      dropped them: messages with no common English word (about 11%), with symbols such as emoji
      or bullets (6%), and with accents or the person's own name (3%). Later checks of the two
      largest groups found few false alarms but fewer catches. With no common English word, it
      caught 73 of 535 misses and no message was a false alarm to both judges, in 2,372 messages.
      With symbols, it caught 89 of 751 misses and raised 1 false alarm in 1,551 ordinary
      messages, labelled by one judge.
    - No real Desktop chats were tested.

  - `bge-small-miss-v1` caught about 19% of missed requests (at least 260 of 1,409) and raised 3
    false alarms in 3,039 ordinary messages on new free accounts. Paid accounts are not
    independently confirmed: it raised 3 in 391 on a reused test set, and at most 2 in 2,260 on
    rows that also set the cutoff.

- <a id="follow-up-signal-labels"></a>**Follow-up signal labels.**
  [`PrecisionFollowUp`](../../apps/server/src/telemetry/PrecisionFollowUp.ts) adds three, to every
  event including `abstain`, so there is a rate per app.
  - **While few people use the app, someone with access to the analytics could guess who a
    labelled event came from, because the app and the day can narrow it down.** A rare app or
    mod, or a day with one person using a team build, can point to one install.
  - `workApp`: a public Store app or mod ID from the listings bundled in the build, or `other`.
    Anything private, custom, unknown or unlisted is `other`, as is a run that touched several
    apps. It is the one mod the run's tools named, else the one app they named or whose editable
    copy changed, else the app the chat was opened from.
  - `activity`, from the run's own tools and never from message text: `publish` (opened the
    publish screen), `install` (got a Store app or imported one from GitHub), `mod` (used a mod or
    app source tool, or changed an app's editable copy), `create` (every file change added a
    file), `edit` (other file changes) or `other`. Only runs that edited a file or changed a Store
    app are reviewed, and runs that call some structured app tools are left out, so `publish` and
    `install` are rare, and ordinary `app_action` runs report `other`.
  - `nextStep`, waiting 30 minutes at most: `kept_chatting` (the next message in that chat ran on
    the same model, or restarted the follow-up's run; it may be thanks or a new request, so it
    does not count retries), `switched_model` (the follow-up or the next message used another
    model), `stopped` (the follow-up's run was interrupted), `moved_on` (a message went to another
    chat and none to this one) or `other` (no ending seen). A message added to a run that is
    still working, without restarting it, is not seen.
- **Setup.** Filter onboarding events to `source=welcome` for the first-run page. The same
  picker also opens in Settings (`settings`) and the Connect AI dialog (`connect_ai`).
  Earlier events without a source are ambiguous. `onboarding.plan_failed` with `stage=finish`
  means the completion callback rejected. It does not diagnose authentication failure.
- **Goals step test.** Half of first-run installs that just connected an AI see "What do you want to
  do?" (`goals`) instead of the Store (`store`). Start from `onboarding.completed` with
  `onboardingGroup`: it is sent once, in both groups, before anything differs. Compare what those
  installs do next, joined on install id. Installs without `onboardingGroup` were not in the test
  (Continue without AI, too few goal apps to get, an unsaved group, or a QA override).
  - Do not start from the goals-only events (`stage=goals`, `onboarding.goal_selected`,
    `app_selected`, `browse_all_clicked`, `first_prompt_sent`). They describe one group.
  - The goals are shuffled for each view. `goal` on `onboarding.stage_viewed` with `stage=goals` is
    the one shown first and preselected, so compare picks by it before ranking the goals.
  - A Get sends its own install turn, which counts in `client.turn.requested`. Only a later turn is
    the person's own message. `onboarding.first_prompt_sent` marks that one for a goals app.
  - `desktop.app.chat_sent` covers workspace apps, so none of the goal apps send it.
  - `desktop.app.opened` can arrive before `desktop.app.installed` for the same Get.
- **Keys.** Release and team-DMG builds read `AGENT_NATIVE_POSTHOG_API_KEY` and
  `AGENT_NATIVE_AMPLITUDE_API_KEY` from repository secrets at build time. Without them that sink
  stays off and the others carry on.

## Session recording (Desktop renderer only)

- **Opt-in, off by default.** Nothing records until the user turns on **Session replay** in
  Settings > About (`sessionReplayOptIn`, a local setting that is never synced). Until then the
  renderer makes no call and loads no SDK. Turning it off stops the recorder at once, without
  waiting for the next poll, and a config that arrives after that is dropped.
- **Server decides.** Once opted in, the renderer asks the server for `telemetry.getRecordingConfig`
  (`AnalyticsService.recordingConfig`) at launch and every minute. The answer is `null` unless
  the user opted in, telemetry is on (same env, managed-policy and shell-consent checks as every event) and a PostHog
  key is configured, so the renderer holds no key or opt-out logic of its own. A `null` answer stops
  recording and opts the SDK out within a minute; with no key no `posthog-js` code is loaded and no
  request is made.
- **Replay only.** [`sessionRecording.ts`](../../apps/web/src/lib/sessionRecording.ts) loads
  `posthog-js/full/no-external` (recorder bundled, nothing fetched at runtime) with autocapture,
  pageviews, dead clicks, heatmaps, exception capture, surveys, console logs and network capture
  off, `person_profiles: "never"` and in-memory persistence. Events still flow only through the
  server, so counts are not doubled.
- **Identity.** The SDK is bootstrapped with the server's install `distinct_id` and registers
  `product` and `app_name` as `agent-native-desktop`, `app_surface: desktop`, so recordings join the
  same person as the server's events and filter apart from the public apps.
- **Joining a recording to events.** Desktop reads the current replay session from the
  [recorder](../../apps/web/src/lib/sessionRecording.ts) while recording is active, sampled in
  and opted in. It sends the pair only to the environment that supplied the recording config.
  Queued events and sessions retired at stop receive no attribution.
  The [server](../../apps/server/src/telemetry/AnalyticsService.ts) checks the Desktop surface,
  install identity and SDK session format. Only PostHog receives the replay session ID.
  Other events keep their server session. Anonymous feedback stays first-party and unlinked.
- **Masking.** `maskAllInputs: true`, `maskTextSelector: "*"` (all text), and iframes, webviews,
  images, video, canvas and `[data-ph-no-capture]` are blocked. `maskAttributeFn` empties every
  attribute outside a layout allowlist (`class`, `role`, widget state), so titles,
  labels, inline styles, placeholders and links are cleared. `maskReplayUrl` reduces page
  addresses to the screen name (`#/threads`, `#/settings`, `#/settings/about`). Recordings show layout and
  clicks only, never prompts, responses, code, file names, paths or thread ids.
  [`sessionRecording.privacy.browser.test.ts`](../../apps/web/src/lib/sessionRecording.privacy.browser.test.ts)
  runs the real SDK against synthetic secrets and fails if any reaches a replay event.
- **Origin.** The SDK only starts after a CORS read of its remote config, so
  [`RemoteRequestHeaders.ts`](../../apps/desktop/src/window/RemoteRequestHeaders.ts) keeps the
  `Origin` header for the exact PostHog Cloud hosts (`us.i`, `us-assets.i`, `eu.i`,
  `eu-assets.i` on HTTPS) and strips it everywhere else. A self-hosted PostHog host would need
  adding there.
