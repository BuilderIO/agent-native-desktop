# Upstream T3 Code Sync (`pingdotgg/t3code`)

`BuilderIO/agent-native-desktop` intentionally tracks [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code) closely (the Cursor / VS Code fork model). Staying close to upstream lets us inherit core orchestration improvements, provider adapters, and performance fixes while keeping Builder's workspace apps, Fleet Board bridge, and branding isolated in clear fork boundaries.

> **Golden rule:** Always land upstream syncs on `main` with a **merge commit** (`git merge --no-ff upstream/main` / `merge_method=merge`). **Never squash or rebase** an upstream sync PR — squashing discards the shared merge-base and causes every subsequent sync to re-conflict on already-resolved history.

## How Syncing Works

The [hourly workflow](../.github/workflows/sync-upstream.yml) opens one `sync/upstream-*` PR and leaves the branch unchanged while its checks run. An authorized shipping agent or maintainer lands a green, review-clean PR with a merge commit. The sync workflow never merges its own PRs. Incoming `.github/` changes still need human review before pushing. If the tip conflicts, the job can still open a PR for an earlier clean batch. The **Upstream sync conflicts** issue records the remaining conflict and stays open until the tip reaches main.

A separate scheduled agent checks for blocked syncs every six hours. It checks for an existing repair first, then resolves a coherent batch in a dedicated worktree when needed. The same local checks and PR requirements apply to agent and maintainer repairs. See [Development](./operations/development.md#upstream-sync) for the job's health checks.

### Branch & Release Flow

```text
pingdotgg/t3code (main)
  ──[merge commit via sync-upstream.yml or conflict resolution PR]──▶ origin/main
  ──[auto-merge via sync-main-into-team-dmg.yml]──────────────────▶ origin/team-dmg
  ──[notarized macOS build via desktop-team-dmg.yml]──────────────▶ releases/tag/team-latest
```

## Checking Commit Drift

Run these commands from any local clone or worktree to measure how far `origin/main` is behind `pingdotgg/t3code`:

```bash
git remote add upstream https://github.com/pingdotgg/t3code.git 2>/dev/null || true
git fetch origin main
git fetch upstream main

BASE=$(git merge-base origin/main upstream/main)
echo "Shared merge-base:                   $(git rev-parse --short "$BASE")"
echo "Upstream commits ahead of main:      $(git rev-list --count "${BASE}..upstream/main")"
echo "Builder commits ahead of merge-base: $(git rev-list --count "${BASE}..origin/main")"
```

To preview what the automated sync script would do (clean merge vs. exact conflicting files) without pushing or opening a PR:

```bash
node scripts/sync-upstream.ts --upstream https://github.com/pingdotgg/t3code.git --dry-run
```

## Changes brought over early

Delete an entry once the sync that contains it lands.

- **pingdotgg/t3code#63120 (`82b9c81219c`), storage limit only:** the limit on long tool text, in `apps/server/src/orchestration-v2/`.
  - `toolItemStorage.ts` and its test: take upstream's versions.
  - `ProviderEventIngestor.ts`: keep our `capProviderItemForStorage` call in place of upstream's `capToolItemForStorage`. `TurnGrants.ts` needs the full input of an open app call.
  - `EventSink.ts`: keep our two `capEndedAppCall` calls, which shorten app calls the server ends itself.
  - `ProviderEventIngestor.test.ts`: keep our "stored text" tests.
  - The "Delete old tool calls" setting was left out. It stays off by default, as upstream has it.

## Conflict resolution

Use this procedure when resolving upstream drift:

- [ ] **Check open state:** Inspect the open **`Upstream sync conflicts`** issue and any existing `sync/upstream-*` PR so you do not open duplicate sync PRs.
- [ ] **Start from a clean detached worktree off fresh `origin/main`:**

  ```bash
  git fetch origin main
  git fetch upstream main
  git worktree add --detach ../wt-sync-upstream origin/main
  cd ../wt-sync-upstream
  git checkout -b "sync/upstream-$(date -u +%Y-%m-%d)"
  ```

- [ ] **Merge upstream without rebasing:** For a smaller batch, substitute the chosen first-parent commit for the upstream tip.

  ```bash
  git merge --no-ff upstream/main
  ```

- [ ] **Resolve conflicts while respecting the fork boundary:**
  - **Preserve Builder's intentional changes:**
    - `agent-native/**` (brand assets, shell, connected workspaces, native bridge, runtime)
    - `README.md` and `docs/UPSTREAM-T3-SYNC.md`
    - `apps/server/src/agentNativeApps/**`, `apps/server/src/fleetBoardBridge*`, `apps/server/src/cli/board.ts`, and `packages/contracts/src/agentNativeApps.ts` / `packages/contracts/src/fleetBoard.ts`
    - Builder release & CI workflows: `.github/workflows/desktop-team-dmg.yml`, `.github/workflows/sync-main-into-team-dmg.yml`, `.github/workflows/pr-required.yml`, `.github/workflows/sync-upstream.yml`
    - `scripts/brand-url-guard.mjs` and deploy host configs (`apps/web/vercel.ts`, `apps/marketing/vercel.ts`)
  - **Adopt upstream improvements** across core orchestration, provider adapters, terminal/git/diff performance, and shared client runtime, re-applying Builder hooks only where needed.
- [ ] **Trace conflicts back to the shared revision.** Compare each side with the merge base, including renamed files. Keep upstream's implementation when a fix has since arrived in both histories. Retain app-specific behavior at the launcher, app context or driver boundary. Record any remaining core override and the failing case it protects in the PR.
  - For chat, keep the send guard around asynchronous app context reads. Hold a read while typing and pressing Enter again. Reload during an upload in both an existing chat and a new one. Verify the prompt survives, a newer draft wins and removing one environment leaves other drafts alone.
  - For providers, change only the model list during a run, then separately change accounts under the same provider ID. Verify the first turn can finish and that the next turn uses the new account. Exercise local and SSH sign-in, cancellation and retry. Preserve managed executable discovery when adopting an upstream driver.
  - For SQLite, compare migration names and bodies as well as numbers. Desktop already recorded its own migrations 112–121 and mapped T3's 112–124 to 122–134. Preserve shipped ledger entries, assign fresh IDs to new migrations and update the migration head. Exercise a populated older database, a second open, a missing row and a conflicting entry using disposable copies.
- [ ] **Run local verification before pushing:**

  ```bash
  vp run check:changed
  pnpm --filter t3 run typecheck
  pnpm exec vp run --filter @t3tools/web typecheck
  node scripts/brand-url-guard.mjs apps/web/vercel.ts apps/marketing/vercel.ts
  ```

  If translation catalogs were touched, also run `vp run i18n:check`.

- [ ] **Open a clean sync PR targeting `main`:**
  - Title: `Sync upstream YYYY-MM-DD`
  - Include the upstream commit range (`<merge-base>..<upstream-sha>`), commit count, and a brief note on any non-trivial conflict resolutions.
- [ ] **Land with a merge commit once CI is green:**
  - Merge using **Create a merge commit** (`merge_method=merge`) — **never squash or rebase**.
- [ ] **Verify downstream team build:**
  - Confirm [`.github/workflows/sync-main-into-team-dmg.yml`](../.github/workflows/sync-main-into-team-dmg.yml) merges `main` into `team-dmg` cleanly and triggers [`.github/workflows/desktop-team-dmg.yml`](../.github/workflows/desktop-team-dmg.yml) to refresh [`releases/tag/team-latest`](https://github.com/BuilderIO/agent-native-desktop/releases/tag/team-latest).
  - Once main contains the upstream tip, confirm the next `.github/workflows/sync-upstream.yml` run closes the **`Upstream sync conflicts`** tracking issue automatically.
- [ ] **Clean up:** Remove the temporary worktree once merged (`git worktree remove ../wt-sync-upstream`).
