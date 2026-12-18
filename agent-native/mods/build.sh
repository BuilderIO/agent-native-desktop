#!/usr/bin/env bash
# Build only on a disposable worker without signing or publishing permissions.
set -euo pipefail
app=$1
pins=$(node --input-type=module - "$app" <<'NODE'
import { editorSourceById, editorSourceSpecs } from "./agent-native/shell/editorSources.ts";
if (process.argv[2] === "--list") {
  console.log(JSON.stringify(editorSourceSpecs.filter(spec => spec.kind === "rust-trunk").map(spec => spec.id)));
  process.exit(0);
}
const spec = editorSourceById(process.argv[2]);
if (spec?.kind !== "rust-trunk") process.exit(2);
console.log(spec.revision, spec.fontsRevision, spec.webDir, spec.canvasId, spec.source, spec.fontsSource);
NODE
)
if [[ "$app" == --list ]]; then
  echo "$pins"
  exit
fi
read -r rev fonts web canvas editor_repo fonts_repo <<< "$pins"
if [[ ${2:-} == --cache-key ]]; then
  echo "$rev-$fonts"
  exit
fi
trunk_version=0.22.2
trunk_sha=26fca8a9952e46cd7d8b8b9a2e2c1786c090fc14b8e10b6678ab4d0f9f1a385f
case "$app" in
  figcraft)
    export RUSTC_BOOTSTRAP=1
    export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-Ctarget-feature=+simd128 -Zlocation-detail=none"
    ;;
  photocraft)
    trunk_version=0.21.14
    trunk_sha=f2b4680cd239693a646a2795e4633c625328d7b2a044fbe749fa3a2fe9e7036b
    ;;
esac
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
  git -C "$work/$1" fetch -q --depth=1 "$3.git" "$2"
  git -C "$work/$1" checkout -q --detach "$2"
}
checkout "$app" "$rev" "$editor_repo"
checkout craft-fonts "$fonts" "$fonts_repo"
export CRAFT_FONTS_DIR="$work/craft-fonts" CRAFT_FONTS_REQUIRED=1
cd "$work/$app"
if [[ -f "$mods/$app/001-native.patch" ]]; then git apply "$mods/$app/"*.patch; fi
(cd "$web" && "$work/trunk" build --release --locked)
if [[ "$app" == pdfcraft ]]; then
  # The second WASM module is the OCR worker. The pinned xtask verifies its models.
  # shellcheck source=/dev/null
  source packaging/env.sh
  stage_models "$PWD/dist/web/models"
fi
if [[ "$app" == figcraft || "$app" == photocraft ]]; then test -s dist/web/agent-native.js; fi
grep -Fq "id=\"$canvas\"" dist/web/index.html
for wasm in dist/web/*.wasm; do test -s "$wasm"; done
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
cp NOTICE LICENSE-* "$out/"
if test -f ATTRIBUTION.md; then cp ATTRIBUTION.md "$out/"; fi
if test -d licenses; then cp -R licenses "$out/"; fi
cp "$CRAFT_FONTS_DIR"/{ATTRIBUTION.md,LICENSE-*} "$out/font-notices/"
(cd "$CRAFT_FONTS_DIR" && find fonts -name '*.txt' -exec cp --parents '{}' "$out/font-notices/" \;)
