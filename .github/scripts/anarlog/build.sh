#!/bin/bash
set -euo pipefail

# Community sources from desktop_v2.0.22. Never build the enterprise workspace.
revision=a755e7843bd832b7ce4077913ec47b82e5eb45bb
# Give the patched Store build a distinct version so existing installs can update.
export APP_VERSION=2.0.24
scripts="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d "$TMPDIR/anarlog.XXXXXXXX")"
out="$TMPDIR/stock"
cd "$work"
git init -q
git remote add origin https://github.com/fastrepl/anarlog.git
git sparse-checkout set .cargo apps/desktop apps/api crates packages skills/anarlog assets scripts \
  apps/web/public/fonts/catalog/notosans apps/web/public/fonts/catalog/notoserifdevanagari
git fetch --depth=1 --filter=blob:none origin "$revision"
git checkout --quiet --detach "$revision"
test ! -e enterprise
cmp LICENSE "$scripts/LICENSE"
cmp LICENSING.md "$scripts/LICENSING.md"
git apply "$scripts/managed.patch"
# The updater tests embed this release plan even when filtering to recording tests.
test -s scripts/desktop-release-platforms.json

export SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
export CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0 CARGO_PROFILE_RELEASE_STRIP=debuginfo
export CARGO_NET_GIT_FETCH_WITH_CLI=true
# Codeberg times out on fetch. The author's GitHub mirror has the locked
# commit, but no branch points to it. Expose it as a branch for Cargo's
# short-rev lookup without changing the upstream manifest or lockfile.
whisper=129b9826dc8c385f6a28198bdc4f8a275385fe85
git init -q --bare --initial-branch=locked "$work/whisper-rs.git"
git -C "$work/whisper-rs.git" fetch --no-tags https://github.com/tazz4843/whisper-rs.git \
  "$whisper:refs/heads/locked"
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0="url.file://$work/whisper-rs.git.insteadOf"
export GIT_CONFIG_VALUE_0=https://codeberg.org/tazz4843/whisper-rs
(
  cd apps/desktop
  rustup toolchain install --profile minimal
  # Compile the test target first, sharing its release dependencies with the app.
  cargo test --locked --release --lib --no-run
  cargo test --locked --release --lib -- \
    onboarding_is_durable_and_reuses_the_welcome_session \
    notification_buttons_route_like_shipping \
    event_reminders_fire_once_inside_five_minutes_and_rearm_for_a_moved_start \
    open_meeting_on_a_reminder_only_opens_its_link_even_while_recording \
    late_active_event_after_failed_start_does_not_resurrect_listening_or_block_new_capture \
    account_change_before_root_start_cleans_up_prepared_records_and_allows_retry \
    aborted_retry_start_restores_previous_pending_marker
  cargo build --locked --release --bin desktop-gpui
)
python3 "$scripts/package.py" "$out"
cd "$out"
shasum -a 256 Anarlog.zip | tee SHA256SUMS
