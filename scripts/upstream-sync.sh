#!/usr/bin/env bash
# Merge an upstream branch into this repo's base branch as a PR, or flag why not.
#
#   upstream-sync.sh <upstream-url> <upstream-branch> <base-branch> [prefix]
#
# Clean merge   -> pushes <prefix>/<date> and opens a ready PR into <base-branch>.
# Conflicts     -> merge is aborted, nothing is pushed; an issue labelled
#                  "upstream-sync" lists the conflicting paths. Nothing is ever
#                  resolved automatically: a person (or agent) resolves in a task
#                  worktree, where git rerere replays earlier resolutions.
# Never rebases, never force-pushes. DRY_RUN=1 prints the outcome and changes
# nothing remote. Needs: git, gh (GH_TOKEN with contents + pull-requests + issues).
set -euo pipefail

UPSTREAM_URL=${1:?upstream url}
UPSTREAM_BRANCH=${2:?upstream branch}
BASE=${3:?base branch}
PREFIX=${4:-sync/upstream}
DRY_RUN=${DRY_RUN:-0}
LABEL=upstream-sync

say() { printf '%s\n' "$*"; [ -n "${GITHUB_STEP_SUMMARY:-}" ] && printf '%s\n' "$*" >>"$GITHUB_STEP_SUMMARY" || true; }

# Per-command config only: never write to the repo's shared .git/config.
G=(git -c rerere.enabled=true -c "user.name=${GIT_AUTHOR_NAME:-upstream-sync}" -c "user.email=${GIT_AUTHOR_EMAIL:-upstream-sync@users.noreply.github.com}")

git remote get-url upstream >/dev/null 2>&1 || git remote add upstream "$UPSTREAM_URL"
git fetch --no-tags origin "$BASE"
git fetch --no-tags upstream "$UPSTREAM_BRANCH"

UP=upstream/$UPSTREAM_BRANCH
if git merge-base --is-ancestor "$UP" "origin/$BASE"; then
  say "Up to date: $UP is already contained in origin/$BASE."
  exit 0
fi

open_prs=$(gh pr list --state open --search "head:$PREFIX" --json number,headRefName --jq '[.[] | select(.headRefName | startswith("'"$PREFIX"'"))] | map(.number) | join(",")')
if [ -n "$open_prs" ]; then
  say "Skipped: an upstream sync PR is already open (#$open_prs). Merge or close it first."
  exit 0
fi

ahead=$(git rev-list --count "origin/$BASE..$UP")
branch="$PREFIX-$(date -u +%Y%m%d)"
git checkout -B "$branch" "origin/$BASE"

if "${G[@]}" merge --no-commit --no-ff "$UP" >/tmp/upstream-merge.log 2>&1; then
  conflicts=""
else
  conflicts=$(git diff --name-only --diff-filter=U)
  # Modify/delete and add/add conflicts also show up in the status codes.
  conflicts=$(printf '%s\n%s\n' "$conflicts" "$(git status --porcelain | awk '/^(DU|UD|AU|UA|AA|DD) /{print $2}')" | sort -u | sed '/^$/d')
fi

if [ -n "$conflicts" ]; then
  count=$(printf '%s\n' "$conflicts" | wc -l | tr -d ' ')
  git merge --abort
  body="Merging \`$UP\` ($ahead commits) into \`$BASE\` conflicts in $count file(s). Nothing was pushed.

\`\`\`
$conflicts
\`\`\`

Resolve in a task worktree: \`git merge --no-ff $UP\` (rerere replays recorded resolutions), resolve each hunk keeping our intentional edits, then open the PR."
  say "Conflicts in $count file(s):"; say "$conflicts"
  if [ "$DRY_RUN" = 1 ]; then exit 0; fi
  gh label create "$LABEL" --color 5319e7 --description "Upstream merge needs a human" 2>/dev/null || true
  existing=$(gh issue list --label "$LABEL" --state open --json number --jq '.[0].number // empty')
  if [ -n "$existing" ]; then
    gh issue comment "$existing" --body "$body"
  else
    gh issue create --label "$LABEL" --title "Upstream sync blocked by $count conflicting file(s)" --body "$body"
  fi
  exit 0
fi

files=$(git diff --cached --name-only | wc -l | tr -d ' ')
say "Clean merge: $ahead upstream commits, $files files changed."
if [ "$DRY_RUN" = 1 ]; then git merge --abort || true; exit 0; fi

"${G[@]}" commit -m "Merge $UPSTREAM_BRANCH from upstream ($ahead commits)"
git push origin "$branch"
gh pr create --base "$BASE" --head "$branch" \
  --title "Merge upstream $UPSTREAM_BRANCH ($ahead commits)" \
  --body "Automated merge of \`$UP\` into \`$BASE\`: $ahead upstream commits, $files files. The merge applied cleanly; review CI before merging. Merge with a merge commit (not squash) so the next sync sees the shared history."
