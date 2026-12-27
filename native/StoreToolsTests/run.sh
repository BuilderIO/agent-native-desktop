#!/bin/sh
set -eu
cd "$(dirname "$0")"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
for tool in Bruno CompareEdits CompareFolders ReviewChanges DiagramReview Meetily; do
  set --
  if [ "$tool" = Meetily ]; then set -- ../StoreTools/NativeGuestWindow.swift; fi
  swiftc "$@" "../StoreTools/$tool.swift" "$tool/main.swift" -o "$out/$tool"
  "$out/$tool"
done
swiftc -O ../StoreTools/*.swift -o "$out/store-tools"
