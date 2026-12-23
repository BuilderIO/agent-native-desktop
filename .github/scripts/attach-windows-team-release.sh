#!/usr/bin/env bash
# Only extend the published release built by this run. Never create or promote a release,
# overwrite an installer with different bytes, or upload latest.yml before the installer
# and blockmap are uploaded and verified by digest.
set -euo pipefail

repo=$1
tag=$2
version="0.2.$GITHUB_RUN_NUMBER"
[[ "$tag" == "v$version" ]]

exe="release/Agent-Native-$version-x64.exe"
blockmap="$exe.blockmap"
manifest="release/latest.yml"
for file in "$exe" "$blockmap" "$manifest"; do
  test -s "$file"
done

sha256_digest() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print "sha256:" $1}'
  else
    shasum -a 256 "$1" | awk '{print "sha256:" $1}'
  fi
}

api="repos/$repo/releases"
release=$(gh api "$api/tags/$tag")
jq -e '.draft == false' <<<"$release" >/dev/null

asset() {
  jq -er --arg name "$1" '.assets[] | select(.name == $name and .state == "uploaded")' <<<"$release"
}

matches() {
  local file=$1 digest
  digest=$(sha256_digest "$file")
  asset "${file##*/}" | jq -e --arg digest "$digest" '.digest == $digest' >/dev/null
}

for file in "$exe" "$blockmap"; do
  if asset "${file##*/}" >/dev/null 2>&1; then
    matches "$file"
  else
    gh release upload "$tag" "$file" --repo "$repo"
  fi
done

release=$(gh api "$api/tags/$tag")
for file in "$exe" "$blockmap"; do
  matches "$file"
done

if asset "${manifest##*/}" >/dev/null 2>&1; then
  matches "$manifest"
  exit 0
fi

gh release upload "$tag" "$manifest" --repo "$repo"
release=$(gh api "$api/tags/$tag")
matches "$manifest"
