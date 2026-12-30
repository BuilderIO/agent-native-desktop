#!/bin/bash
set -euo pipefail

# Community sources from desktop_v2.0.22. Never build the enterprise workspace.
revision=a755e7843bd832b7ce4077913ec47b82e5eb45bb
# Give the patched Store build a distinct version so existing installs can update.
export APP_VERSION=2.0.23
scripts="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d "$TMPDIR/anarlog.XXXXXXXX")"
out="$TMPDIR/stock"
cd "$work"
git init -q
git remote add origin https://github.com/fastrepl/anarlog.git
git sparse-checkout set .cargo apps/desktop apps/api crates packages skills/anarlog assets
git fetch --depth=1 --filter=blob:none origin "$revision"
git checkout --quiet --detach "$revision"
test ! -e enterprise
cmp LICENSE "$scripts/LICENSE"
cmp LICENSING.md "$scripts/LICENSING.md"
git apply "$scripts/managed.patch"

export SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
export CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0 CARGO_PROFILE_RELEASE_STRIP=debuginfo
export CARGO_NET_GIT_FETCH_WITH_CLI=true
# Cargo.lock pins the same commit in the author's GitHub mirror. Codeberg's
# Git endpoint can time out even when it returns the refs successfully.
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0=url.https://github.com/tazz4843/whisper-rs.git.insteadOf
export GIT_CONFIG_VALUE_0=https://codeberg.org/tazz4843/whisper-rs
(
  cd apps/desktop
  rustup toolchain install --profile minimal
  cargo build --locked --release --bin desktop-gpui
  cargo test --locked --release --lib -- \
    onboarding_is_durable_and_reuses_the_welcome_session \
    open_meeting_on_a_reminder_only_opens_its_link_even_while_recording \
    late_active_event_after_failed_start_does_not_resurrect_listening_or_block_new_capture \
    account_change_before_root_start_cleans_up_prepared_records_and_allows_retry \
    aborted_retry_start_restores_previous_pending_marker
)
python3 "$scripts/package.py" "$out"
cd "$out"
shasum -a 256 Anarlog.zip | tee SHA256SUMS
