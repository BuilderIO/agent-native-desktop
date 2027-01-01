# Observability

## Local traces and event-loop stalls

Choose the server's state directory first. Local traces are always on. Stdout is ephemeral
except for SSH launches (`~/.t3/ssh-launch/<state>/server.log`).

| Server                      | State directory                        |
| --------------------------- | -------------------------------------- |
| Linked worktree             | `$PWD/.t3/userdata` from the repo root |
| Plain dev                   | `$HOME/.t3/dev`                        |
| Production or explicit home | `<home>/userdata`                      |

To summarize a linked worktree offline, even if the server is stalled, run

```sh
T3CODE_TRACE_FILE="$PWD/.t3/userdata/logs/server.trace.ndjson" t3 trace summary --since 30m --limit 40
```

- Stalls over two seconds produce `server.eventLoop.stall` spans and `event-loop-stalls.ndjson`
  beside the trace. For SQLite, check `db.connection` and subtract `db.lock_wait_ms` (queue time).
- At Info or above with timing enabled, local traces and Diagnostics sample about 1/256 of
  successful, event-free routine spans under 10 ms. This biases counts and averages for SQLite,
  routine workflow spans and `routineSpan` operations. Use `T3CODE_TRACE_MIN_LEVEL=Debug` for full
  traces. OTLP is unaffected.
- Metrics stay in-process without export. Active-span logs become span events unless
  `T3CODE_OTLP_LOGS_URL` exports them directly.

## Diagnostic bundle (desktop)

**Help > Export Diagnostics...** (also **Settings > Diagnostics > Export diagnostics** in the desktop app) asks where to save (default: the OS Downloads folder), writes one `.zip`, and reveals it. It is the thing to ask an employee to send. Code: `apps/desktop/src/diagnostics/`; the Settings button calls `desktopBridge.exportDiagnostics` and is absent on web and mobile, where there is no Electron shell to read local logs.

- **Contents:** `app-info.json` (app version, build time, stage, update channel, OS and arch, Electron/Chrome/Node versions, an allowlisted subset of desktop settings), and under `logs/` the newest 8 MiB of each of `desktop.trace.ndjson`, `server.trace.ndjson`, `event-loop-stalls.ndjson` and `server-child.log` (rotated backups are joined oldest to newest; `server-child-<instance>.log` from secondary backends such as WSL gets its own entry), plus `*.log` from Electron's `app.getPath("logs")`. `crash/` lists crash dump file names and dates (never their contents) and, on macOS, includes the last three `Agent-Native*.ips`/`.crash` reports.
- **Allowlist, not blocklist:** only the log names above are read from the log directory, so heap snapshots, databases, `settings.json`, `provider/` and auth or secret files cannot enter by accident. A new setting or log joins the bundle only by being added to `DesktopDiagnostics.ts` or `DiagnosticsBundle.ts`.
- **Scrubbing:** every text file passes `scrubText` first: bearer/basic tokens, `Authorization` and `Cookie` headers, values under secret-looking keys (JSON, query strings, env assignments, `--password x` flags), URL passwords, JWTs, common provider key shapes, private keys and email addresses are replaced, and the home directory becomes `~`. This is pattern matching, not a guarantee: server traces can still hold project paths and thread titles, so ask the person to send the file only to us.
- **Not included:** the server's `provider/` transcripts, `renderer-history.ndjson`, client settings, saved environments.

## Local OTLP stack (Grafana LGTM)

```sh
docker run --name lgtm -p 3000:3000 -p 4317:4317 -p 4318:4318 --rm -ti grafana/otel-lgtm
```

Open `http://localhost:3000` (`admin`/`admin`), export OTLP URLs in the shell, and restart the server from that same shell (packaged desktop apps launched from Finder/Dock/Start Menu do not inherit shell env vars):

```sh
export T3CODE_OTLP_TRACES_URL=http://localhost:4318/v1/traces
export T3CODE_OTLP_METRICS_URL=http://localhost:4318/v1/metrics
export T3CODE_OTLP_LOGS_URL=http://localhost:4318/v1/logs
export OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=development
vp run dev
```

[Endpoint precedence](../user/telemetry.md#export-diagnostics-to-your-own-opentelemetry-receiver)
matters when mixing exporters. T3 URLs take priority and use T3 headers. Standard endpoints
use OTEL headers. Distinguish installs with `OTEL_RESOURCE_ATTRIBUTES`. Service names are fixed.
`T3CODE_OTEL_SDK_DISABLED=true` stops server and desktop exports while local traces continue.

## Heap snapshots

On macOS or Linux, choose the state directory above. For a linked worktree, verify the process
before sending anything. Never signal Electron or the launcher.

```sh
state="$PWD/.t3/userdata"
pid="$(jq -er '.pid' "$state/server-runtime.json")" && ps -p "$pid" -o command=
```

Only after confirming the target server, run `kill -USR2 "$pid"` **once**. This can pause it for
over a minute and needs roughly one heap's worth of free RAM. Avoid swapping hosts.

Open `$state/logs/server-<pid>-<timestamp>.heapsnapshot` in Chrome DevTools Memory. It contains
tokens, secrets and thread content. Never share publicly. Delete it when finished.
