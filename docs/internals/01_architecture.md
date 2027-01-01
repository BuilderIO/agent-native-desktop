# Architecture

Run work on the environment that owns it, even when desktop bundles a local server.
Never redirect a settings write to another host. **All environments** edits currently
connected hosts once. Client preferences stay local.

## Durable intent and side effects

- Acknowledgement means [intent committed](../../apps/server/src/orchestration-v2/EventSink.ts).
  Commit events, projections, receipts and outbox together. Notify after commit.
  Keep I/O outside decisions except short local checks needed to accept a command.
- [Workers](../../apps/server/src/orchestration-v2/EffectWorker.ts) preserve per-thread ordering
  across lanes. A hung provider must not block Stop or cleanup. Retire lost-process effects on restart.
- The bounded log cannot rebuild projections. Preserve them and keep old events decodable across upgrades.
  [Step retention](../../apps/server/src/orchestration-v2/StepRetention.ts) can remove steps and
  execution nodes silently. Persist lasting output in messages, attachments or `inline_work_output`.

## Turn completion and checkpoints

Provider duration and activity end with the provider turn. Until its checkpoint commits,
readers show capture pending and commands wait behind it. Keep checkpoints off the user's branch.
Reject unsupported conversation rollback before touching files. Only the server decides settlement.

## Desktop process isolation

Isolate potentially blocking native calls in workers or children with deadlines.
Load native modules dynamically in Electron main. Only launch-critical work belongs before the first window.

## Desktop host and mods

Host Core owns the parts that must work with every optional change disabled. It verifies and
mounts the pinned app, serves offline assets, authenticates the guest port, scopes reads and
writes to the visible document, tracks dirty state, and commits or rolls back editions. Native
toolchains, trusted patch digests and source path restrictions belong here. A mod cannot change
its own permissions. Keep exceptions for shipped base patches in the source spec and out of
imported packages.

Use a `ModDescriptor` for an independently removable change to what a person sees or can do.
A descriptor supplies a stable app and mod identity, kind, compatibility and initial state.
Source patches refer to pinned revisions, runtime assets and CSS to their enablement switch,
and workspace settings or native toggles to their owning service. The same identity drives
discovery, installed state, removal and recovery. Translated names and descriptions stay in
the web layer. Apply defaults only on first acquisition. An existing empty list records a
deliberate choice.

Two features cross that boundary.

- The host detects appearance changes and delivers them only to compatible local frames.
  Automatic Light/Dark Mode Sync is visible and on by default. Its persisted
  `independent-theme` flag means the person opted out. A fixed dark palette is a separate
  source mod and must leave that preference intact.
- The host captures selections and checks frame, document, thread and target freshness.
  The selection chip is default-on presentation. Disabling it must suppress the attachment
  and clear its pending context. It must never grant permission to write or weaken stale
  selection checks.

A script injected into a guest can contain both kinds of behavior. File transport and
focus handling stay in the host. Launcher tabs, importing a selected image into PhotoCraft,
agent mentions, layer comments, chart assistance and optional styles need visible switches.
Serving their script alone is insufficient evidence that the feature is enabled. Existing
bundled integrations without a switch remain migration work. Preserve their stored choices
when introducing descriptors, including the inverted `original-tabs` flag.

## Bundled computer-use CLI

The macOS app ships the pinned `agent-desktop` CLI in `Resources/agent-desktop/`, signed with the app
and kept out of `app.asar`, so the Accessibility and Screen Recording grants belong to T3 Code rather
than to a download under another path or a terminal. Do not move it to a download-at-runtime, a
wrapper, or the user's `PATH`: the CLI refuses a helper that is not its own regular, single-link,
correctly named sibling (`agent-desktop-macos-helper`) in a non-writable folder, so symlinks and
hard links break it. `npm pack --ignore-scripts` is deliberate; the package's install script
downloads binaries.

The version lives in `apps/server/src/computerUse/agentDesktopVersion.json`, read by both the server
and `scripts/build-desktop-artifact.ts`. Bump it together with the `agent-desktop` entry in
`third-party-licenses.config.json` (a test enforces the match). Desktop passes the staged path to
the server as `agentDesktopPath` in the backend bootstrap, only for a packaged macOS app that has the
file. Everywhere else the server leaves it unset and falls back to `PATH`.
