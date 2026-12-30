# Architecture

T3 Code keeps execution in the environment that owns the workspace. Web, desktop, and mobile
clients control it over authenticated RPC. A remote client must never substitute its own filesystem,
provider credentials, or machine state for the environment's. The desktop app bundles a server,
but its renderer follows the same boundary.

## Ownership boundaries

- **Server (`apps/server`).** Owns provider processes, terminals, Git, checkpoints, durable state,
  and project files.
- **Client runtime (`packages/client-runtime`).** Owns shared connection management and domain
  state across web, desktop, and mobile so reconnect and multi-environment behavior do not diverge.
  Clients supply platform services and UI. See [connection runtime](./09_connection-runtime.md) and
  [remote environments](./05_remote.md).
- **Contracts (`packages/contracts`).** The typed wire boundary between independently versioned
  clients and servers. Subscriptions send only the state a client needs. Authentication of a socket
  does not authorize every method on it; see [environment auth](./04_environment-auth.md).
- **Providers (`packages/provider-*`).** Provider-specific protocols and quirks stay behind an
  adapter. Orchestration and clients read capabilities, never provider names. See
  [providers](./03_providers.md).

## Settings ownership

Client preferences live in the current client; environment defaults and project overrides live on
their owning server. An unavailable settings target must never fall back to another environment.
**All environments** is an explicit bulk edit of currently connected servers, not a durable global
default or sync promise.

## Durable intent and side effects

Orchestration state is decided as events, and persisted projections are the source of truth once
applied. The [orchestrator](../../apps/server/src/orchestration-v2/Orchestrator.ts) serializes
commands and decides events from current state.
[EventSink](../../apps/server/src/orchestration-v2/EventSink.ts) commits events, persisted
projections, command receipts, and outbox effects in one database transaction, then notifies
subscribers.

The [effect worker](../../apps/server/src/orchestration-v2/EffectWorker.ts) runs side effects after
commit and feeds results back as commands. A command acknowledgement therefore means intent
committed, not that provider, checkpoint, or follow-up work finished. Never put external I/O in the
database transaction. Keep it out of command decisions too, except for short local file system reads
that decide whether to accept the command: moving a thread checks that the destination folder
exists, and a rewind that restores files resolves real paths to check that no other thread shares
the worktree. Effects tied to a lost provider process are retired on recovery rather than replayed.
Effects run in separate worker lanes by kind so a hung provider call cannot hold up a Stop or
cleanup, but one thread's effects still run in order across lanes.

The event log retains only a bounded replay window, so projections cannot be rebuilt from scratch
from the log. Retained events must remain decodable across upgrades: schema changes affect stored
history at startup, not just live RPC traffic.

Projected steps (tool calls, their output, reasoning) are not permanent either. Where the Labs
setting `deleteOldToolCalls` is on,
[step retention](../../apps/server/src/orchestration-v2/StepRetention.ts) deletes them in the
background, without an event: the text a person or a later provider needs is in the messages. A
feature must not depend on an old step or its output, and a reader must not treat a missing one as
an error. Output that has to last belongs in a message, an attachment, or a row flagged
`inline_work_output`. The same pass drops a finished step's execution node, because it repeats the
step's item, so follow a step to its attempt through the item.

## Turn completion and checkpoints

A provider turn ending and follow-up work settling (checkpoints, diffs, PR sync) are separate
milestones. Late finalization must not keep the client showing provider work as active or extend
recorded provider duration.

A run is `completed` when its provider turn ends; the turn-end checkpoint is captured afterwards as
an outbox effect, ordered behind the thread's earlier effects. Until that capture commits, readers treat the missing
checkpoint as pending, and command decisions still see the run as `waiting`, so steers, queued
turns, rollback and restore line up behind the capture.

Checkpoints use hidden Git refs so workspace snapshots never add commits to the user's branch.
Reverting a checkpoint must coordinate workspace state with the provider conversation: if the
provider cannot roll back its conversation, reject the revert before touching the filesystem.

Thread settlement is server-owned. Clients render persisted settlement state rather than deriving it
from local clocks or PR caches.

## Desktop process isolation

Native capabilities that can crash or stall (such as accessibility or window-capture helpers) run in
isolated child processes or workers with deadlines. The Electron main process loads native modules
itself only through dynamic imports, never top-level ones, and anything it loads during startup can
delay or crash the launch. Keep that to short system calls startup needs, such as the Windows
registry reads through `ffi-rs` and `koffi` before the first window. Clerk's bridge also loads
`@clerk/electron-passkeys` there, before Electron is ready.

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

See the [glossary](./00_glossary.md) for shared terms and the
[development runbook](../operations/00_development.md) for setup and checks.
