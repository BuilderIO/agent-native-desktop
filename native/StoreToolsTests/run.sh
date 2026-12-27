#!/bin/sh
set -eu
cd "$(dirname "$0")"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
for tool in Bruno CompareEdits CompareFolders ReviewChanges DiagramReview Meetily Handy; do
  set --
  if [ "$tool" = Meetily ] || [ "$tool" = Handy ]; then set -- ../StoreTools/NativeGuestWindow.swift; fi
  swiftc "$@" "../StoreTools/$tool.swift" "$tool/main.swift" -o "$out/$tool"
  "$out/$tool"
done
openwhispr=../../agent-native/upstream/mods/openwhispr/mods
set -- "$openwhispr/transcript-corrections/TranscriptCorrections.swift" "$openwhispr/caption-check/CaptionCheck.swift"
swiftc "$@" OpenWhispr/main.swift -o "$out/OpenWhispr"
"$out/OpenWhispr"
swiftc -O ../StoreTools/*.swift "$@" -o "$out/store-tools"
