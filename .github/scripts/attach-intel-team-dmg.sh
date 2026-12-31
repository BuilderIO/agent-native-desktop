#!/usr/bin/env bash
# Only extend the release built by this run. Never move a tag, promote a release,
# overwrite an installer or point an updater at unverified assets.
set -euo pipefail
repo=$1
tag=$2
version="0.2.$GITHUB_RUN_NUMBER"
[[ "$tag" == "v$version" || "$tag" == team-latest ]]
api="repos/$repo/releases"
release=$(gh api "$api/tags/$tag")
asset() {
  jq -er --arg name "$1" '.assets[] | select(.name == $name and .state == "uploaded")' <<<"$release"
}
matches() {
  local file=$1 digest
  digest=$(shasum -a 256 "$file" | awk '{print "sha256:" $1}')
  asset "${file##*/}" | jq -e --arg digest "$digest" '.digest == $digest' >/dev/null
}
# GitHub release mutations can fail transiently (e.g. HTTP 500) after partially
# applying. Retry uploads outright; verify renames and deletes by re-reading
# asset state instead of trusting the failed response.
retry_upload() {
  local attempt
  for attempt in 1 2 3 4 5; do
    if gh release upload "$@"; then return 0; fi
    sleep $((attempt * 5))
  done
  return 1
}
rename_asset() {
  local id=$1 name=$2 attempt
  for attempt in 1 2 3 4 5; do
    if gh api --silent -X PATCH "$api/assets/$id" -f name="$name"; then return 0; fi
    if [[ "$(gh api "$api/assets/$id" --jq .name 2>/dev/null || true)" == "$name" ]]; then
      return 0
    fi
    sleep $((attempt * 5))
  done
  return 1
}
delete_asset() {
  local id=$1 attempt
  for attempt in 1 2 3 4 5; do
    if gh api --silent -X DELETE "$api/assets/$id"; then return 0; fi
    if ! gh api "$api/assets/$id" >/dev/null 2>&1; then return 0; fi
    sleep $((attempt * 5))
  done
  return 1
}
if [[ "$tag" == team-latest ]]; then
  # Read under the same lock as promotion. Even identical arm64 bytes are
  # insufficient authority to change a different version's Intel alias.
  current=$(gh release download "$tag" --repo "$repo" --pattern latest-mac.yml -O - |
    awk '$1 == "version:" { print $2 }')
  if [[ "$current" != "$version" ]] || ! matches release/Agent-Native-arm64.dmg; then
    echo "The team download has moved on. Leaving it unchanged."
    exit 0
  fi
fi
for file in release/*-arm64.*; do
  matches "$file"
done
for file in release/*-x64.*; do
  if asset "${file##*/}" >/dev/null; then
    if matches "$file"; then continue; fi
    # Only the private moving alias can still refer to the previous Intel build.
    [[ "$tag" == team-latest && "$file" == release/Agent-Native-x64.dmg ]]
    retry_upload "$tag" "$file" --repo "$repo" --clobber
  else
    retry_upload "$tag" "$file" --repo "$repo"
  fi
done
release=$(gh api "$api/tags/$tag")
for file in release/*-x64.*; do
  matches "$file"
done
if matches release/latest-mac.yml; then exit 0; fi

# Stage and verify the new manifest before changing the public name. Keep the
# previous asset available for rollback if the second rename fails.
old=$(asset latest-mac.yml | jq -er .id)
next="pending-mac-$GITHUB_RUN_ID.yml"
cp release/latest-mac.yml "$next"
retry_upload "$tag" "$next" --repo "$repo" --clobber
release=$(gh api "$api/tags/$tag")
matches "$next"
new=$(asset "$next" | jq -er .id)
rename_asset "$old" "previous-mac-$GITHUB_RUN_ID.yml"
if ! rename_asset "$new" latest-mac.yml; then
  rename_asset "$old" latest-mac.yml
  exit 1
fi
delete_asset "$old"
