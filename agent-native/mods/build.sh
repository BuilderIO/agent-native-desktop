#!/usr/bin/env bash
# Build only on a disposable worker without signing or publishing permissions.
set -euo pipefail
case "$1" in
  figcraft)
    trunk_version=0.22.2
    trunk_sha=26fca8a9952e46cd7d8b8b9a2e2c1786c090fc14b8e10b6678ab4d0f9f1a385f
    rev=7caa0f2a188a0ce83e7d50562dfff50d81705d20
    fonts=37827adc41fd165f9a9234ac40f94dbad353aa69
    export RUSTC_BOOTSTRAP=1
    export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-Ctarget-feature=+simd128 -Zlocation-detail=none"
    ;;
  photocraft)
    trunk_version=0.21.14
    trunk_sha=f2b4680cd239693a646a2795e4633c625328d7b2a044fbe749fa3a2fe9e7036b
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
# Pin each toolchain to the version used by its corresponding editor.
curl -fsSL --retry 3 "https://github.com/trunk-rs/trunk/releases/download/v$trunk_version/trunk-x86_64-unknown-linux-gnu.tar.gz" -o "$work/trunk.tgz"
echo "$trunk_sha  $work/trunk.tgz" | sha256sum -c -
tar -xzf "$work/trunk.tgz" -C "$work" trunk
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
(cd "apps/$app-web" && "$work/trunk" build --release)
test -s dist/web/agent-native.js
test -s dist/web/index.html
test -s dist/web/*.wasm
mkdir -p "$out/font-notices"
cp -R dist/web/. "$out/"
# PhotoCraft's WASM skips embedded craft fonts. Serve one Japanese fallback on demand
# without copying the entire font checkout into every Desktop download.
if [[ "$app" == photocraft ]]; then
  font=fonts/biz-ud-pgothic/BIZUDPGothic-Regular.ttf
  mkdir -p "$out/${font%/*}"
  cp "$CRAFT_FONTS_DIR/$font" "$out/$font"
  # Web PhotoCraft defaults to Hans for shared Han characters such as 東京.
  grep -F " | $font | " "$CRAFT_FONTS_DIR/fonts/manifest.txt" |
    sed 's/ | Jpan,Latn | / | Jpan,Hans,Latn | /' > "$out/fonts/manifest.txt"
  grep -Fq ' | Jpan,Hans,Latn | ' "$out/fonts/manifest.txt"
fi
cp NOTICE LICENSE-* ATTRIBUTION.md "$out/"
if test -d licenses; then cp -R licenses "$out/"; fi
cp "$CRAFT_FONTS_DIR"/{ATTRIBUTION.md,LICENSE-*} "$out/font-notices/"
(cd "$CRAFT_FONTS_DIR" && find fonts -name '*.txt' -exec cp --parents '{}' "$out/font-notices/" \;)
