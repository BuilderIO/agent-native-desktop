#!/bin/sh
set -eu
cd "$(dirname "$0")"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
for tool in Bruno CompareEdits CompareFolders ReviewChanges DiagramReview MeetingReview Meetily Handy; do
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

# An update can unlink an executable while it is still running. Exercise the
# kernel's saved launch spelling, including paths relative to the child's cwd.
bundle="$out/active/Anarlog.app"
other="$out/other/Anarlog.app"
bin="$bundle/Contents/MacOS"
mkdir -p "$bin" "$other"
ln -s "$bin" "$out/alias"
mkfifo "$out/ready"

# Shells can expand ./server to an absolute path. Pass the spelling to execv directly.
cc -x c -o "$out/idle" - <<'C'
#include <stdio.h>
#include <unistd.h>
int main(int argc, char **argv) {
    if (argc == 2) return execv(argv[1], argv + 1);
    puts("ready");
    fflush(stdout);
    sleep(60);
}
C

deletedExecutable() (
  binary=$1 launch=$2 expected=$3
  cp "$out/idle" "$binary"
  (cd "$(dirname "$binary")" && exec "$out/idle" "$launch") > "$out/ready" &
  child=$!
  trap 'kill "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true' EXIT
  read -r ready < "$out/ready"
  test "$ready" = ready
  if test "$expected" != 0; then
    test "$("$out/store-tools" --anarlog-in-use "$bundle")" = 1
  fi
  rm "$binary"
  status=0
  result=$("$out/store-tools" --anarlog-in-use "$other") || status=$?
  if test "$expected" = unknown; then
    test "$status" = 2
    test -z "$result"
  else
    test "$status" = 0
    test "$result" = 0
    test "$("$out/store-tools" --anarlog-in-use "$bundle")" = "$expected"
  fi
)

deletedExecutable "$bin/anarlog" "$bin/anarlog" 1
deletedExecutable "$bin/anarlog" "$out/alias/anarlog" 1
if test -d "$bundle/contents/macos"; then
  deletedExecutable "$bin/anarlog" "$bundle/contents/macos/anarlog" 1
fi
deletedExecutable "$out/server" ./server 0
deletedExecutable "$bin/anarlog" ./anarlog unknown
deletedExecutable "$bin/anarlog-cli" ./anarlog-cli unknown
deletedExecutable "$bin/char-chrome-native-host" ./char-chrome-native-host unknown
deletedExecutable "$bin/server" ../../../Anarlog.app/Contents/MacOS/server unknown
