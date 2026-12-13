#!/usr/bin/env bash
# Build only on a disposable worker without signing or publishing permissions.
set -euo pipefail
case "$1" in
  figcraft)
    rev=7caa0f2a188a0ce83e7d50562dfff50d81705d20
    fonts=37827adc41fd165f9a9234ac40f94dbad353aa69
    export RUSTC_BOOTSTRAP=1
    export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-Ctarget-feature=+simd128 -Zlocation-detail=none"
    ;;
  photocraft)
    rev=3d66f4ef4448acd3ff969884df052d4b8cacf2f7
    fonts=cc9269cd8d8258785dac603fba3122e5d2556795
    ;;
  *) exit 2 ;;
esac
app=$1
mods=$(cd "$(dirname "$0")" && pwd)
out=$PWD/apps/desktop/prod-resources/editor-defaults/$app
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
checkout() {
  git init -q "$work/$1"
  git -C "$work/$1" fetch -q --depth=1 "https://github.com/storytold/$1.git" "$2"
  git -C "$work/$1" checkout -q --detach "$2"
}
checkout "$app" "$rev"
checkout craft-fonts "$fonts"
export CRAFT_FONTS_DIR="$work/craft-fonts" CRAFT_FONTS_REQUIRED=1
cd "$work/$app"
git apply "$mods/$app/"*.patch
(cd "apps/$app-web" && trunk build --release)
test -s dist/web/agent-native.js
test -s dist/web/index.html
test -s dist/web/*.wasm
mkdir -p "$out/font-notices"
cp -R dist/web/. "$out/"
cp NOTICE LICENSE-* ATTRIBUTION.md "$out/"
if test -d licenses; then cp -R licenses "$out/"; fi
cp "$CRAFT_FONTS_DIR"/{ATTRIBUTION.md,LICENSE-*} "$out/font-notices/"
(cd "$CRAFT_FONTS_DIR" && find fonts -name '*.txt' -exec cp --parents '{}' "$out/font-notices/" \;)
