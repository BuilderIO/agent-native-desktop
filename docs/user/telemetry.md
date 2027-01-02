# Product usage data and diagnostics

This fork sends no telemetry to upstream T3 or Axiom. It sends usage analytics to Builder's own Agent-Native Analytics (`https://analytics.agent-native.com/track`) and, when configured in official builds or environment variables, to Builder's PostHog and Amplitude projects (`AGENT_NATIVE_POSTHOG_API_KEY`, `AGENT_NATIVE_AMPLITUDE_API_KEY`). Prompts, responses, file paths, file contents, emails, and credentials are never sent (unless you explicitly approve an [agent feedback](#agent-feedback) card with conversation text attached).

## Telemetry levels

**Off** stops usage events. **Minimal** is the default and sends usage events, such as screens viewed, setup steps and apps installed or opened, with a limited set of fields for each. **Full** also sends error reports and additional diagnostic fields. An environment or administrator setting that disables telemetry takes precedence over your choice. Session replay has a separate control.

## Product usage events

Events carry a random per-install ID and a per-run session ID (except for agent feedback and the follow-up signal below) and contain metadata only: route name (never a thread or project ID), app name, provider, catalog model name (non-catalog models report as custom), reasoning effort, permission mode, turn/request outcome (with a fixed reason label when a request fails), what kind of app or mod task a T3 tool was used for and whether it worked, whether a request used any tool (none, some, or unknown, with a rough count; never which tool or what it touched), duration, release channel, app version, platform, sanitized WSL distribution family (never custom distro names), and token counts (child-agent token counts reported separately). When a T3 Connect account or device is linked, an `install.owner_observed` event carries a one-way hash of that account or device ID. Provider (OpenAI or Claude) account IDs are never sent.

Team builds of the desktop app also send a follow-up signal. When you follow up on a finished file edit, or on a change the assistant made in an Agent-Native app, a check on your machine judges whether your message suggests the work missed what you asked. This includes work where a command, tool call or edit failed along the way, as long as an edit or app change went through and the assistant's last reply came after it; work where you or the app refused a step is left out. The signal sends that answer, whether the work was a file edit or an Agent-Native app action, which version of the check answered, whether any step failed along the way (yes or no, never which step, how many or why), and three labels from fixed lists: which public Agent-Native app or mod (anything else reads "other"), the kind of work (such as edit or create), and what you did next (such as kept chatting or stopped). No text from your chat is sent. The signal also carries a one-off random ID, the date without the time, and the app's name and build type, but no install ID or app version. PostHog is told not to store your IP address or look up your location for it, and Agent-Native Analytics stores neither. It leaves on its own 5 minutes to 2 hours later. Until then it waits in a small file on your computer that holds only what it sends and the date; if you quit first, it leaves 5 minutes to 2 hours after the next start. If you quit while the app is still noting what you did next (up to 30 minutes after your follow-up), the signal is finished with what it has noted so far and saved the same way. A crash before then loses it. The file is deleted when the signal is sent, after 7 days unsent, and when you turn product usage data off (at the next start if the app was closed). While few people use the app, someone with access to the analytics could guess who a labelled event came from, because the app and the day can narrow it down. Each service also records when it arrived.

Session replays are off by default. Both the client and primary host must allow Full telemetry. When PostHog is configured and you turn on **Settings → About → Session replay**, the desktop app records layout, clicks, and scrolling, with all text, inputs, images, video, canvas, frames, and webviews masked before leaving the machine (no console output or network requests). Turning that switch off stops recording at once. Turning product usage data off also stops replays, once you restart the app.

## Disable telemetry

- **Server / CLI**: Set `T3CODE_TELEMETRY_ENABLED=false`, `AGENT_NATIVE_TELEMETRY=0` (or `false`), or `DO_NOT_TRACK=1` before starting (`DO_NOT_TRACK=1` takes precedence). CI environments (`CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, `JENKINS_URL`) disable telemetry by default unless `T3CODE_TELEMETRY_ENABLED=true`.
- **Desktop app**: Export `T3CODE_TELEMETRY_ENABLED=false`, `AGENT_NATIVE_TELEMETRY=0`, or `DO_NOT_TRACK=1` in your shell profile (macOS/Linux) or user environment variables (Windows) and restart.
- **Testing / guards**: Point events elsewhere with `AGENT_NATIVE_ANALYTICS_ENDPOINT` and `AGENT_NATIVE_ANALYTICS_PUBLIC_KEY`. `scripts/guard-no-upstream-egress.ts` runs in CI to keep upstream telemetry hosts and keys out of the tree.
- **Managed policy**: Administrators can set `"telemetry": false` in [managed policy](./managed-policy.md#other-capabilities) for servers and desktop apps.
- **Mobile app**: Toggle **Send crash reports** and **Send connection traces** separately in **Settings → About → Diagnostics**.

## Relay connection diagnostics

T3 Connect and relay tracing are upstream's hosted service and are off in this fork. To disable product events from the server, use the opt-outs above (`DO_NOT_TRACK=1` wins over `T3CODE_TELEMETRY_ENABLED=true`). Relay tracing also stops when `T3CODE_OTEL_SDK_DISABLED` or `OTEL_SDK_DISABLED` turns OpenTelemetry export off.

## Agent feedback

Optional tool for agents to report Agent-Native bugs or missing capabilities to Agent-Native Analytics. Configure in **Settings → Labs → Agent feedback**:

- **Off** (default): Feedback tools and `t3 feedback` are disabled.
- **When I ask**: Agents submit a report only when you ask, shown as an interactive approval card before anything leaves your machine.
- **Automatic**: Also sends minimal automated reports (problem kind + tool/command name only - no text or conversation) when an agent hits a T3 tool failure; enables `t3 feedback` CLI reporting (up to 10/hour).

Approval cards show exact payloads (expected/actual/workaround, turn outline with no text, and optional **Include the conversation** up to 16 KB). File paths, usernames, hostnames, git remotes, and secret-like strings are scrubbed before saving, and reports use one-off random IDs. Reports go only to Agent-Native Analytics, never to PostHog or Amplitude, and nothing is sent while telemetry is off. Inspect local reports with `t3 feedback list [--json]`.

## Agent activity for mobile notifications

**Settings → Sharing & access → Publish agent activity** sends project/thread titles, model names, and turn status to the T3 Connect relay for [mobile notifications and live activities](./remote-access.md#mobile-notifications). This is independent of telemetry—turn it off directly on the host if you don't want it.

## Export diagnostics to your own OpenTelemetry receiver

Open **Settings → Maintenance → Diagnostics** (per environment) and enter OTLP HTTP endpoints (e.g. `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to verify connectivity.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` env vars override saved settings (use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents for auth and protobuf). Saved endpoints are sent without headers (neither `T3CODE_OTLP_HEADERS` nor `OTEL_EXPORTER_OTLP_*HEADERS`). For a collector that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
