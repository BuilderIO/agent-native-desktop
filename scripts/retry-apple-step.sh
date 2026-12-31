#!/usr/bin/env bash
# Bounded retry for the Apple-service calls that sign, notarize and staple a release DMG.
#
# Source this file, then call:
#   apple_retry <label> <command> [args...]   run a command, retrying only clearly temporary failures
#   apple_notarize <dmg>                      notarytool submit --wait without ever resubmitting an issued ID
#
# A failure is retried only when its output matches a known temporary Apple or network error and
# matches no permanent one. Unknown errors, invalid or rejected notarization, bad credentials and a
# missing signing identity fail on the first attempt. The caller keeps `set -e`, so a final failure
# stops the step with the command's own exit status.
#
# Tuning (tests set these): APPLE_RETRY_ATTEMPTS (default 3), APPLE_RETRY_DELAYS (default "5 20 60",
# seconds before attempts 2, 3, ...). Commands are never echoed, so credentials in their arguments
# stay out of this helper's own output.

_apple_permanent_re='Invalid|Rejected|Unauthorized|[Ss]tatus code: 40[0-3]|[Ii]nvalid credentials|no identity found|item could not be found|[Aa]uthentication'
_apple_timestamp_re='timestamp service is not available|A timestamp was expected but was not found|The timestamp was not trusted'
_apple_transient_re=$_apple_timestamp_re'|[Tt]imed? ?out|network connection was lost|Could not connect|[Cc]onnection (was )?(reset|refused|lost)|[Tt]emporarily unavailable|[Ss]ervice [Uu]navailable|[Ss]tatus code: 5[0-9][0-9]|Internal Server Error|Bad Gateway|Gateway Time-?out|Could not find base64 encoded ticket|NSURLErrorDomain Code=-1009([^0-9]|$)|appears to be offline|No network route'

# _apple_should_retry <output-file> <attempt> <attempts-allowed> [app-signing]
_apple_should_retry() {
  [ "$2" -lt "$3" ] || return 1
  if [ "${4:-false}" = true ]; then
    # Only the final codesign failure can justify rebuilding. Earlier output includes
    # unrelated identifiers like UNAUTHORIZED_RETRY_CAP and invalidate_cache. The build
    # also notarizes inside electron-builder; a temporary notary upload failure after
    # that marker retries the same way (2026-12-31: abortedUpload connectTimeout to
    # notary-submissions-prod failed the x64 build unretried).
    awk -v timestamp="$_apple_timestamp_re" -v permanent="$_apple_permanent_re" -v transient="$_apple_transient_re" '
      /Command failed:/ { signing = /Command failed: codesign /; retry = 0 }
      signing && $0 ~ timestamp { retry = 1 }
      signing && tolower($0) ~ tolower(permanent) { exit 1 }
      /Failed to notarize via notarytool|abortedUpload/ { notary = 1 }
      notary && tolower($0) ~ tolower(permanent) { exit 1 }
      notary && $0 ~ transient { retry = 1 }
      END { if (!retry) exit 1 }
    ' "$1"
    return $?
  fi
  if grep -Eiq "$_apple_permanent_re" "$1"; then return 1; fi
  grep -Eiq "$_apple_transient_re" "$1"
}

# apple_backoff <label> <attempt-that-just-failed> <attempts-allowed>
_apple_backoff() {
  local delays delay
  read -r -a delays <<<"${APPLE_RETRY_DELAYS:-5 20 60}"
  delay=${delays[$(($2 - 1))]:-${delays[${#delays[@]} - 1]}}
  echo "::warning::$1 hit a temporary Apple service error; retry $2 of $(($3 - 1)) after ${delay}s"
  sleep "$delay"
}

apple_retry() {
  local app_signing=false attempts=${APPLE_RETRY_ATTEMPTS:-3} attempt=1 out rc
  if [ "$1" = --app-signing ]; then
    app_signing=true
    if [ "$attempts" -gt 2 ]; then attempts=2; fi
    shift
  fi
  local label=$1
  shift
  while :; do
    out=$(mktemp)
    if "$app_signing"; then
      # Stream the long build and preserve a failed command’s status through tee.
      if (set -o pipefail; "$@" 2>&1 | tee "$out"); then rc=0; else rc=$?; fi
    else
      if "$@" >"$out" 2>&1; then rc=0; else rc=$?; fi
      cat "$out"
    fi
    if [ "$rc" -eq 0 ]; then rm -f "$out"; return 0; fi
    if _apple_should_retry "$out" "$attempt" "$attempts" "$app_signing"; then
      rm -f "$out"
      _apple_backoff "$label" "$attempt" "$attempts"
      attempt=$((attempt + 1))
      continue
    fi
    rm -f "$out"
    return "$rc"
  done
}

# apple_notarize <dmg>: needs APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID in the environment.
# The first attempt is exactly the previous `notarytool submit --wait`. If it fails after Apple issued a
# submission ID, later attempts wait on that same ID instead of uploading the DMG again.
apple_notarize() {
  local dmg=$1 attempts=${APPLE_RETRY_ATTEMPTS:-3} attempt=1 id="" out rc
  while :; do
    out=$(mktemp)
    if [ -z "$id" ]; then
      if xcrun notarytool submit "$dmg" --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait >"$out" 2>&1; then rc=0; else rc=$?; fi
    else
      if xcrun notarytool wait "$id" --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" >"$out" 2>&1; then rc=0; else rc=$?; fi
    fi
    cat "$out"
    # Treat a negative notarization verdict as terminal even if the command exits successfully.
    if grep -Eiq 'status:[[:space:]]*(Invalid|Rejected)' "$out"; then
      rm -f "$out"
      if [ "$rc" -eq 0 ]; then return 1; fi
      return "$rc"
    fi
    if [ "$rc" -eq 0 ]; then rm -f "$out"; return 0; fi
    if [ -z "$id" ]; then
      id=$(grep -Eo '(id:[[:space:]]+|https://appstoreconnect[.]apple[.]com/notary/v2/submissions/)[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}' "$out" | awk 'NR == 1 { print substr($0, length($0) - 35) }' || true)
    fi
    if _apple_should_retry "$out" "$attempt" "$attempts"; then
      rm -f "$out"
      _apple_backoff "notarytool" "$attempt" "$attempts"
      attempt=$((attempt + 1))
      continue
    fi
    rm -f "$out"
    return "$rc"
  done
}
