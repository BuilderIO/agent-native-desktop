# Upstream T3 Code Sync (`pingdotgg/t3code`)

`BuilderIO/agent-native-desktop` intentionally tracks [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code) closely (the Cursor / VS Code fork model). Staying close to upstream lets us inherit core orchestration improvements, provider adapters, and performance fixes while keeping Builder's workspace apps, Fleet Board bridge, and branding isolated in clear fork boundaries.

> **Golden rule:** Always land upstream syncs on `main` with a **merge commit** (`git merge --no-ff upstream/main` / `merge_method=merge`). **Never squash or rebase** an upstream sync PR — squashing discards the shared merge-base and causes every subsequent sync to re-conflict on already-resolved history.

## How Syncing Works

Two layers keep this repo current with `pingdotgg/t3code`:

1. **Automated clean-merge workflow (`.github/workflows/sync-upstream.yml`)**
   - Runs `node scripts/sync-upstream.ts --upstream https://github.com/pingdotgg/t3code.git` on a schedule (and on `workflow_dispatch` or green CI on `sync/upstream-*`).
   - When `upstream/main` merges cleanly, it pushes a dated branch (`sync/upstream-YYYY-MM-DD`), opens **`Sync upstream YYYY-MM-DD`**, and merges it via merge commit once checks pass.
   - When conflicts occur, it aborts cleanly without pushing and updates the single tracking issue titled **`Upstream sync conflicts`** with the exact upstream commit range and conflicting file list.
2. **Weekly Fleet T3-sync job**
   - Runs weekly to catch drift whenever automated merges are blocked by conflicts.
   - Checks commit drift against `pingdotgg/t3code`, reads the open **`Upstream sync conflicts`** tracking issue, resolves conflicts in a clean worktree while preserving Builder's intentional additions, verifies CI checks locally, and opens a clean merge-commit PR to `main`.

### Branch & Release Flow

```text
pingdotgg/t3code (main)
  ──[merge commit via sync-upstream.yml or weekly Fleet sync PR]──▶ origin/main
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

## Weekly Sync & Conflict-Resolution Checklist

Follow this checklist whenever the weekly Fleet T3-sync job (or a maintainer) resolves upstream drift:

- [ ] **Check open state:** Inspect the open **`Upstream sync conflicts`** issue and any existing `sync/upstream-*` PR so you do not open duplicate sync PRs.
- [ ] **Start from a clean detached worktree off fresh `origin/main`:**

  ```bash
  git fetch origin main
  git fetch upstream main
  git worktree add --detach ../wt-sync-upstream origin/main
  cd ../wt-sync-upstream
  git checkout -b "sync/upstream-$(date -u +%Y-%m-%d)"
  ```

- [ ] **Merge upstream without rebasing:**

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
  - Confirm the next `.github/workflows/sync-upstream.yml` run closes the **`Upstream sync conflicts`** tracking issue automatically.
- [ ] **Clean up:** Remove the temporary worktree once merged (`git worktree remove ../wt-sync-upstream`).
