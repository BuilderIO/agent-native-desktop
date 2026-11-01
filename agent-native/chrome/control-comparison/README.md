# Reproduce the control checks

Run from the repository root. The fresh `verify.ts` uses the local guarded control implementation, the pinned reviewed bridge, an existing Playwright installation, esbuild, and an isolated headless Chromium. Set these environment variables to the respective executable or file paths before running:

- `C2_ESBUILD`: an esbuild executable.
- `C2_PLAYWRIGHT`: Playwright Core's `index.mjs`.
- `C2_BRIDGE`: `packages/desktop-app/src/main/browser-control/bridge.ts` from the reviewed source at `c11def21ec6f59c3e5a0d5c226e428d9782f7a7e`.
- `C2_CHROME`: a headless Chromium executable.

```sh
(
: "${C2_ESBUILD:?}" "${C2_PLAYWRIGHT:?}" "${C2_BRIDGE:?}" "${C2_CHROME:?}"
C2_DIR="$(mktemp -d -t control-check)"
C2_BUNDLE="$C2_DIR/check.mjs"
C2_STATUS=0
"$C2_ESBUILD" agent-native/chrome/control-comparison/verify.ts \
  --bundle --platform=node --format=esm --outfile="$C2_BUNDLE" \
  --alias:@c2/playwright="$C2_PLAYWRIGHT" \
  --alias:@c2/bridge="$C2_BRIDGE" \
  --external:"$C2_PLAYWRIGHT" || C2_STATUS=$?
if [ "$C2_STATUS" -eq 0 ]; then node "$C2_BUNDLE" || C2_STATUS=$?; fi
rm -f "$C2_BUNDLE"
rmdir "$C2_DIR"
exit "$C2_STATUS"
)
```

The command exits nonzero if a row fails and writes the per-row receipt to `verification.json`. It uses synthetic loopback servers and a fresh headless browser context; no signed-in profile is used. See `DECISION.md` for the comparison, scope and limitations. `run.ts` is the retained earlier exploratory harness, and `REPORT.md` is its historical report.
