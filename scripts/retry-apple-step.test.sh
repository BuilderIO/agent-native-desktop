#!/usr/bin/env bash
# Behaviour tests for scripts/retry-apple-step.sh. Plain bash, no dependencies: bash scripts/retry-apple-step.test.sh
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=retry-apple-step.sh
source "$here/retry-apple-step.sh"

export APPLE_ID=qa@example.invalid APPLE_APP_SPECIFIC_PASSWORD=sentinel-secret-value APPLE_TEAM_ID=TEAM000000
sleeps=""
sleep() { sleeps="$sleeps $1"; }
failures=0
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
check() { # check <name> <actual> <expected>
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$3] got [$2]"; failures=$((failures + 1)); fi
}

# scripted <output...>: each call prints the next scripted output and fails unless it is "OK".
calls=0
script=()
scripted() {
  local line=${script[$calls]:-OK}
  calls=$((calls + 1))
  if [ "$line" = OK ]; then echo "done"; return 0; fi
  echo "$line"
  return "${SCRIPT_RC:-1}"
}
run() { # run <script lines...>; sets calls, rc, output
  script=("$@"); calls=0; sleeps=""
  # Not command substitution: that would run in a subshell and lose the call counters.
  apple_retry "step" scripted >"$tmp" 2>&1; rc=$?; output=$(cat "$tmp")
}

TS="error: The timestamp service is not available."
UNTRUSTED="preview.webp: The timestamp was not trusted."
MISSING="A timestamp was expected but was not found."

run OK; check "success runs once" "$calls/$rc" "1/0"
run "$TS" OK; check "temporary timestamp error retries then succeeds" "$calls/$rc" "2/0"
run "$UNTRUSTED" "$MISSING" OK; check "both timestamp wordings are retried" "$calls/$rc" "3/0"
check "default delays grow 5 then 20" "$sleeps" " 5 20"
run "$TS" "$TS" "$TS" OK; check "gives up after three attempts" "$calls/$rc" "3/1"
SCRIPT_RC=7 run "$TS" "$TS" "$TS"; check "keeps the command's own exit status" "$rc" "7"
unset SCRIPT_RC
run "The network connection was lost." OK; check "network drop retries" "$calls/$rc" "2/0"
run "Error: NSURLErrorDomain Code=-1009 The Internet connection appears to be offline." OK; check "offline poll retries" "$calls/$rc" "2/0"
run "HTTP status code: 503, service unavailable" OK; check "5xx retries" "$calls/$rc" "2/0"
run "Error: Could not find base64 encoded ticket in response for 'x'" OK; check "staple ticket lag retries" "$calls/$rc" "2/0"
run "status: Invalid"; check "invalid notarization is not retried" "$calls/$rc" "1/1"
run "status: Rejected"; check "rejected notarization is not retried" "$calls/$rc" "1/1"
run "Error: HTTP status code: 401. Invalid credentials. $TS"; check "bad credentials win over a temporary-looking line" "$calls/$rc" "1/1"
run "no identity found"; check "missing signing identity is not retried" "$calls/$rc" "1/1"
run "something nobody has seen before"; check "unknown errors are not retried" "$calls/$rc" "1/1"
APPLE_RETRY_ATTEMPTS=2 run "$TS" "$TS" OK; check "attempt limit is configurable" "$calls/$rc" "2/1"
unset APPLE_RETRY_ATTEMPTS

# Verbose bundler output can name unrelated constants before codesign fails.
builder_ts=$'UNAUTHORIZED_RETRY_CAP invalidate_cache\nCommand failed: codesign --timestamp font.ttf\nfont.ttf: replacing existing signature\nfont.ttf: A timestamp was expected but was not found.\nBuildCommandFailedError: Command exited with non-zero exit code (1)'
run_build() {
  script=("$@"); sleeps=""
  : >"$tmp.calls"
  apple_retry --app-signing "app signing" build >"$tmp" 2>&1; rc=$?
  calls=$(cat "$tmp.calls")
  rm -f "$tmp.calls"
}
build() {
  local n=0
  read -r n <"$tmp.calls" || n=0
  echo "$((n + 1))" >"$tmp.calls"
  echo "${script[$n]:-OK}"
  if [[ "${script[$n]:-OK}" != OK ]]; then return 7; fi
}
run_build "$builder_ts" OK; check "app timestamp error retries past unrelated build output" "$calls/$rc" "2/0"
run_build "$builder_ts" "$builder_ts" OK; check "only one full build retry" "$calls/$rc" "2/7"
run_build "network connection was lost"; check "ordinary build network failure stops" "$calls/$rc" "1/7"
run_build "$TS"; check "timestamp text outside codesign stops" "$calls/$rc" "1/7"
run_build "$builder_ts
Invalid credentials"; check "permanent signing failure wins" "$calls/$rc" "1/7"
run_build "$builder_ts
Command failed: codesign another.dmg
Unknown error"; check "latest codesign failure wins" "$calls/$rc" "1/7"

# Runner loses its network route while electron-builder polls the notary submission (already issued).
notary_offline=$'electron-notarize:helpers work failed\nError: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1009 The Internet connection appears to be offline. UserInfo={_NSURLErrorNWPathKey=unsatisfied (No network route)})\nError: Failed to notarize via notarytool. Failed with unexpected result:'
run_build "$notary_offline" OK; check "notary network loss retries the build once" "$calls/$rc" "2/0"
run_build "$notary_offline" "$notary_offline" OK; check "notary network loss retries only once" "$calls/$rc" "2/7"
run_build "$notary_offline
Invalid credentials"; check "notary network loss with bad credentials stops" "$calls/$rc" "1/7"
run_build "network failed: NSURLErrorDomain Code=-1009 The Internet connection appears to be offline."; check "offline text without notarization stops the build" "$calls/$rc" "1/7"

# apple_notarize with a scripted xcrun. Each entry is "<exit>|<text>". Records the notarytool subcommand used.
ID=1a2b3c4d-1111-2222-3333-444455556666
nscript=(); ncalls=0; subcommands=""
xcrun() {
  if [ "$2" = wait ] && [ "$3" != "$ID" ]; then echo "wrong ID"; return 3; fi
  subcommands="$subcommands $2"
  local entry=${nscript[$ncalls]:-0|Accepted}
  ncalls=$((ncalls + 1))
  echo "${entry#*|}"
  return "${entry%%|*}"
}
notarize() { nscript=("$@"); ncalls=0; subcommands=""; sleeps=""; apple_notarize "Agent-Native.dmg" >"$tmp" 2>&1; rc=$?; output=$(cat "$tmp"); }

notarize "0|status: Accepted"; check "notarize happy path submits once" "$subcommands/$rc" " submit/0"
notarize "1|The network connection was lost." "0|status: Accepted"
check "no ID issued, so the DMG is submitted again" "$subcommands/$rc" " submit submit/0"
notarize "1|Successfully uploaded file
  id: $ID
Error: The request timed out." "0|status: Accepted"
check "issued ID is waited on, never resubmitted" "$subcommands/$rc" " submit wait/0"
notarize "1|  id: $ID
Error: The request timed out." "1|connection reset" "0|status: Accepted"
check "keeps waiting on the same ID across attempts" "$subcommands/$rc" " submit wait wait/0"
notarize "1|  id: $ID
Error: NSURLErrorDomain Code=-1009 The Internet connection appears to be offline." "0|status: Accepted"
check "offline poll keeps waiting on the same ID instead of resubmitting" "$subcommands/$rc" " submit wait/0"
notarize "1|  id: $ID
  status: Invalid"; check "invalid status stops at once" "$subcommands/$rc" " submit/1"
notarize "1|  id: $ID
Error: The request timed out." "1|  id: $ID
  status: Invalid"; check "invalid status found while waiting stops" "$subcommands/$rc" " submit wait/1"
notarize "1|Error: Unauthorized"; check "bad credentials stop at once" "$subcommands/$rc" " submit/1"
notarize "1|timed out" "1|timed out" "1|timed out"; check "notarize gives up after three attempts" "$subcommands/$rc" " submit submit submit/1"

notarize "0|status: Invalid"; check "invalid status fails even on exit zero" "$subcommands/$rc" " submit/1"
notarize "0|status: Rejected"; check "rejected status fails even on exit zero" "$subcommands/$rc" " submit/1"
notarize "1|  id: $ID
Error: timed out." "0|status: Invalid"
check "invalid wait response fails even on exit zero" "$subcommands/$rc" " submit wait/1"
notarize "1|HTTP status code: 403. Connection reset"
check "forbidden fails immediately" "$subcommands/$rc" " submit/1"
notarize "1|NSURLErrorDomain Code=-1202 certificate not trusted"
check "unknown network domain code stops" "$subcommands/$rc" " submit/1"
notarize "1|Error: rejected submission. Service unavailable"
check "rejection wins over service error" "$subcommands/$rc" " submit/1"
notarize "1|  id: $ID
Error: timed out" "0|status: Accepted"

# The helper must not print credentials, and warnings must not echo commands.
case "$output" in *sentinel-secret-value*) check "no credential in helper output" leaked clean ;; *) check "no credential in helper output" clean clean ;; esac

if [ "$failures" -eq 0 ]; then echo "all passed"; else echo "$failures failed"; exit 1; fi
