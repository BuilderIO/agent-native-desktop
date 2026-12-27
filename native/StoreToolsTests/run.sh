#!/bin/sh
set -eu
cd "$(dirname "$0")"
out="$(mktemp -d)"
out="$(cd "$out" && pwd -P)"
trap 'rm -rf "$out"' EXIT
for tool in Bruno CompareEdits CompareFolders ReviewChanges DiagramReview MeetingReview Meetily; do
  set --
  if [ "$tool" = Meetily ]; then set -- ../StoreTools/NativeGuestWindow.swift; fi
  swiftc "$@" "../StoreTools/$tool.swift" "$tool/main.swift" -o "$out/$tool"
  "$out/$tool"
done
openwhispr=../../agent-native/upstream/mods/openwhispr/mods
set -- "$openwhispr/transcript-corrections/TranscriptCorrections.swift" "$openwhispr/caption-check/CaptionCheck.swift"
swiftc "$@" OpenWhispr/main.swift -o "$out/OpenWhispr"
"$out/OpenWhispr"
swiftc -O ../StoreTools/*.swift "$@" -o "$out/store-tools"

# Simulate an app update that removes the executable while its process lives.
bundle="$out/active/Anarlog.app"
other="$out/other/Anarlog.app"
mkdir -p "$bundle/Contents/MacOS" "$other"
binary="$bundle/Contents/MacOS/anarlog"
printf 'import Darwin\nsleep(60)\n' > "$out/idle.swift"
swiftc "$out/idle.swift" -o "$binary"
"$binary" &
child=$!
trap 'kill "$child" 2>/dev/null || true; wait "$child" || true; rm -rf "$out"' EXIT
test "$("$out/store-tools" --anarlog-in-use "$bundle")" = 1
rm "$binary"
test "$("$out/store-tools" --anarlog-in-use "$other")" = 0
test "$("$out/store-tools" --anarlog-in-use "$bundle")" = 1
