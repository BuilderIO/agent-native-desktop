#!/bin/bash
set -euo pipefail

arch=$1
stem="release/Agent-Native-0.2.$GITHUB_RUN_NUMBER-$arch"
mount="$RUNNER_TEMP/desktop-smoke"
unpacked="$RUNNER_TEMP/update"
cpu=arm64
if [[ "$arch" == x64 ]]; then cpu=x86_64; fi
test "$(uname -m)" = "$cpu"
hdiutil attach "$stem.dmg" -nobrowse -readonly -mountpoint "$mount"
trap 'hdiutil detach "$mount" -force' EXIT

apps=("$mount"/*.app)
app=${apps[0]}
resources="$app/Contents/Resources"
executable=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")
binary="$app/Contents/MacOS/$executable"
test "$(ELECTRON_RUN_AS_NODE=1 "$binary" -p process.arch)" = "$arch"
grep -qx 'repo: agent-native-desktop-releases' "$resources/app-update.yml"
grep -qx 'owner: BuilderIO' "$resources/app-update.yml"

# Check every Mach-O slice, including Electron helpers and native modules outside app.asar.
find "$app" -type f -exec file -N -F '|' {} + > "$RUNNER_TEMP/bundle-files"
awk -F'\\|' '$2 ~ /Mach-O/ {print $1}' "$RUNNER_TEMP/bundle-files" > "$RUNNER_TEMP/mach-o"
while IFS= read -r path; do
  lipo "$path" -verify_arch "$cpu" || { echo "Missing $cpu in $path"; exit 1; }
done < "$RUNNER_TEMP/mach-o"
for tool in native/agent-native-{input,audio-input,observe,computer,capture}-helper \
            native/agent-native-companion-identity native/local-voice-helper \
            native/agent-native-store-tools \
            agent-desktop/agent-desktop{,-macos-helper} resource-monitor/t3-resource-monitor \
            apple-speech/t3-apple-speech; do
  grep -Fx "$resources/$tool" "$RUNNER_TEMP/mach-o"
done
# Apps that record are started through this helper.
test -x "$resources/native/agent-native-store-tools"
grep -Fx "$resources/node_modules/@cursor/sdk-darwin-$arch/bin/rg" "$RUNNER_TEMP/mach-o"
grep "/@transcribe-cpp/darwin-$arch-.*/libtranscribe\\.dylib$" "$RUNNER_TEMP/mach-o"
ELECTRON_RUN_AS_NODE=1 "$binary" -e '
  const root = process.argv[1];
  for (const file of [
    "node-pty/build/Release/pty.node",
    "@napi-rs/keyring/keyring.darwin-" + process.arch + ".node",
    "@clerk/electron-passkeys/electron-passkeys.darwin-" + process.arch + ".node"
  ]) {
    require(root + "/" + file);
    console.log("Loaded", file);
  }
' "$resources/app.asar.unpacked/node_modules"
echo "Verified $(wc -l < "$RUNNER_TEMP/mach-o") Mach-O files for $cpu"

# Check the actual updater payload against the mounted app, including its sealed resources.
ditto -x -k "$stem.zip" "$unpacked"
update="$unpacked/${app##*/}"
cmp "$binary" "$update/Contents/MacOS/$executable"
cmp "$resources/app.asar" "$update/Contents/Resources/app.asar"
if [[ "$SIGNED" == true ]]; then
  codesign --verify --deep --strict "$update"
  cmp "$app/Contents/_CodeSignature/CodeResources" "$update/Contents/_CodeSignature/CodeResources"
fi

node .github/scripts/check-team-dmg-builder-runtime.mjs "$binary" "$resources"
ELECTRON_RUN_AS_NODE=1 "$binary" .github/scripts/measure-team-dmg-classifier.mjs "$resources/app.asar/apps/server/dist"
node scripts/smoke-desktop-app.ts --executable "$binary"
