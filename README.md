<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./agent-native/brand/assets/wordmark-on-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./agent-native/brand/assets/wordmark-on-light.svg" />
    <img src="./agent-native/brand/assets/wordmark-on-light.svg" width="320" alt="Agent Native" />
  </picture>
</p>

<h1 align="center">Builder Agent-Native Desktop</h1>

<p align="center">Builder's desktop workspace uniting daily knowledge-work apps and coding agents in one fast interface.</p>

<p align="center">
  <a href="https://github.com/BuilderIO/agent-native-desktop/releases/tag/team-latest"><strong>Download macOS DMG (team-latest)</strong></a> ·
  <a href="#3-minute-daily-drive-setup">3-Minute Setup</a> ·
  <a href="./docs/UPSTREAM-T3-SYNC.md">Upstream T3 Sync</a> ·
  <a href="./docs/README.md">Docs</a>
</p>

## Download (Builder Team Build)

- **Release page:** **[`BuilderIO/agent-native-desktop/releases/tag/team-latest`](https://github.com/BuilderIO/agent-native-desktop/releases/tag/team-latest)**
- **Direct macOS Apple Silicon DMG:** [`Agent-Native-arm64.dmg`](https://github.com/BuilderIO/agent-native-desktop/releases/download/team-latest/Agent-Native-arm64.dmg)

Every commit synced from `main` to `team-dmg` (via [`.github/workflows/sync-main-into-team-dmg.yml`](./.github/workflows/sync-main-into-team-dmg.yml)) is automatically built, Apple Developer ID signed, notarized, stapled, and published to `team-latest` by [`.github/workflows/desktop-team-dmg.yml`](./.github/workflows/desktop-team-dmg.yml).

> **macOS install note:** Open `Agent-Native-arm64.dmg` (Apple Silicon), drag **Agent-Native** into `/Applications`, and launch. The DMG and app are notarized and stapled so Gatekeeper opens them cleanly without workarounds, and installed copies receive automatic in-app updates via `latest-mac.yml`. Approve Microphone and Screen Recording prompts on first launch if you use voice dictation or meeting notes.

## What It Is

Builder Agent-Native Desktop is Builder's maintained fork of [T3 Code](https://github.com/pingdotgg/t3code) — one desktop workspace that brings your daily knowledge-work apps and your coding agents side by side:

- **Daily knowledge-work apps with your agent always alongside you:** **Mail**, **Calendar**, **Granola Meeting Notes**, **Notion-backed Content**, **Decks**, **Analytics**, and **Fleet** (plus Tasks, CRM, Clips, and Brain) running in a unified workspace where your agent reads live context, drafts replies, and navigates views with you.
- **Bring-your-own coding agents:** Drives the agent CLIs you are already signed in to — **Claude Code**, **Codex**, **Cursor**, **Antigravity**, **OpenCode**, **Grok Build**, **Kiro**, **Pi**, **Muse Code**, **fx**, and any [ACP](./docs/user/providers-acp.md) agent — with per-thread git worktrees, diff review, remote access, and one-click PR workflows.
- **Local app forking & customization:** Fork and customize any workspace app locally while keeping your agent harness, connected tools, and memories intact.

## 3-Minute Daily-Drive Setup

1. **Install & sign in**
   - Download and install [`Agent-Native-arm64.dmg`](https://github.com/BuilderIO/agent-native-desktop/releases/tag/team-latest) into `/Applications`, launch **Agent-Native**, and sign in to your Builder workspace.
   - Make sure at least one local coding agent is signed in on your machine (for example, `claude auth login` for Claude Code or `codex login` for Codex CLI; see [Provider setup](./docs/user/install.md#providers)).
2. **Connect your daily apps**
   - Connect **Mail**, **Calendar**, **Notion**, and **Granola** from your workspace settings / app catalog so your agent can inspect threads, schedules, docs, and meeting notes directly in the app pane.
3. **Open Fleet (`/fleet/guide`)**
   - Open **Fleet** in the app rail and visit `/fleet/guide` to see team agents, shared workstreams, and the quick-start guide, then copy a scoped join token from `/agents`.
4. **Connect your local coding harness to Fleet Board**
   - Link your local environment to the shared Fleet Board using the standalone `@agent-native/fleet` CLI (prompts securely for your scoped token or single-use redeem code — never pass tokens in CLI arguments). Agent-Native Desktop automatically detects and joins any board connected via `@agent-native/fleet`:

     ```bash
     npx @agent-native/fleet join <url> --actor <actor> --human <name>
     ```

   - You can also expose Fleet heartbeats, file locks, and steering to Claude Code, Codex, Cursor, or Antigravity via MCP (`npx @agent-native/fleet mcp`), or inspect the bridge in **Settings → Connections → Fleet Board**.

## Local App Forking & Customization

Every workspace app in Agent-Native Desktop is designed to be forked and tailored locally. When you customize an app's UI, views, or workflows with your coding agent, your underlying agent harness, connected integrations, tool permissions, and memories stay intact — so personal and team-specific improvements carry forward without rebuilding your setup.

## Upstream T3 Code Sync Policy

This repository intentionally tracks [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code) closely (the Cursor / VS Code fork model) so Builder continuously inherits upstream performance gains, provider adapters, and core desktop/mobile fixes without drifting into an unmaintainable fork.

- Automated clean-merge checks run via [`.github/workflows/sync-upstream.yml`](./.github/workflows/sync-upstream.yml) (`scripts/sync-upstream.ts`).
- A weekly **Fleet T3-sync** check audits commit drift against `pingdotgg/t3code`, resolves any conflicts against Builder's fork layer, and opens a clean merge-commit PR.
- Read **[`docs/UPSTREAM-T3-SYNC.md`](./docs/UPSTREAM-T3-SYNC.md)** for commit-drift commands, conflict-resolution rules, and the full merge checklist.

## Usage Analytics

This fork sends nothing to upstream T3 (Theo) or to third-party telemetry services. Usage analytics go to Builder's own Agent-Native Analytics (`analytics.agent-native.com`) and are metadata only: provider, model, reasoning effort, durations, token counts, app version and platform, tied to a random per-install id. Prompts, responses, file paths, file contents, emails and credentials are never sent. Opt out with `T3CODE_TELEMETRY_ENABLED=false`, `AGENT_NATIVE_TELEMETRY=0` or `DO_NOT_TRACK=1`; see [`docs/user/telemetry.md`](./docs/user/telemetry.md). CI runs `scripts/guard-no-upstream-egress.ts` so an upstream sync cannot bring upstream telemetry back.

## Upstream Credits & Development

Built on top of [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code), MIT licensed (see [`LICENSE`](./LICENSE)). We are grateful to Theo, Julius, and the T3 Code contributors for building and maintaining the open-source core.

### Local development

```bash
pnpm install
pnpm dev
```

For the Electron desktop app, run `vp run dev:desktop`. Before pushing a PR, verify formatting, lint, knip, typecheck, and affected tests with:

```bash
vp run check:changed
```

See the [development runbook](./docs/operations/development.md), [architecture overview](./docs/internals/01_architecture.md), and [all docs](./docs/README.md) for deeper setup and contributor details.
