# C2 comparison: blocked, neither selected

The executable fixture in `fixture.ts` calls the pinned candidates and the actual labs loopback bridge. `result.json` is its captured run. `exploratory-result.json` preserves the earlier run, including its invalid Nanobrowser navigation attempt; do not count that failure as a veto. This follow-up is still incomplete: there is no winner, no control code has been ported, and a fake tab URL is not a real browser navigation.

## Results

| Criterion                              | Reviewed                                                                                                                                     | Nanobrowser                                                                                                                                                                                                                                                                                                   |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity                               | Attached tab 1; enabled Page and Accessibility.                                                                                              | Shared and listed tab 1; no CDP attach yet. Different operations.                                                                                                                                                                                                                                             |
| Observe, click, type, scroll           | Unproven in common fixture.                                                                                                                  | Unproven in common fixture.                                                                                                                                                                                                                                                                                   |
| Navigate                               | Same-origin URL changed in the fake host; subdomain produced `INVALID_COMMAND`, zero CDP commands, unchanged URL: a valid pre-dispatch veto. | Fake host's `PagePort.goto` sent `Page.navigate`; its tab URL changed to `https://sub.example.test/other` under allow `example.test`. A different domain was refused with zero CDP commands and unchanged URL. The simulated lifecycle reports network idle; redirects and actual page loads were not tested. |
| Background tab                         | Unproven.                                                                                                                                    | Unproven.                                                                                                                                                                                                                                                                                                     |
| Stop                                   | Returned detached; fake debugger detach was called, with input cleanup commands.                                                             | Released tab and closed the fake attachment.                                                                                                                                                                                                                                                                  |
| Authenticated task lease               | Unproven end to end.                                                                                                                         | Unproven end to end; no bridge adapter exists in this fixture.                                                                                                                                                                                                                                                |
| Exact-origin fail-closed on navigation | Subdomain veto demonstrated at command boundary, not redirects.                                                                              | Fails this exact-origin criterion with the tested site allow rule; site rules admit subdomains.                                                                                                                                                                                                               |
| Bounded observations                   | Unproven.                                                                                                                                    | Unproven.                                                                                                                                                                                                                                                                                                     |
| No agent-supplied JavaScript           | Unproven by this fixture.                                                                                                                    | Unproven by this fixture.                                                                                                                                                                                                                                                                                     |
| Release on stop                        | Fake detach only; actual transport revocation not tested.                                                                                    | Fake attachment close only; actual transport revocation not tested.                                                                                                                                                                                                                                           |

The actual labs `BrowserControlLoopbackBridge` was separately exercised over loopback: absent or wrong host bearer returned 401, wrong task token was rejected, a valid token delivered an observe command and accepted its response, and a revoked task token was rejected. This tests the bridge itself, not either candidate's integration with it. Task IDs are identifiers, not credentials. No claim of an authenticated task lease follows. The fixture does not test token rotation or in-flight revocation. `result.json` contains the per-row effects, command lists and single diagnostic timings; their different operations and fake execution make them unsuitable for ranking.

## Blocking dependency

An isolated Playwright headless-shell launch was attempted without ordinary Chrome, a GUI, credentials, or an existing profile. The host sandbox denied macOS Mach service registration (`bootstrap_check_in ... MachPortRendezvousServer: Permission denied (1100)`), and the shell exited with SIGTRAP before a page opened. A real isolated browser is needed to verify DOM, input, frame, redirect and rendered effects for both policies; launching it requires an execution environment that permits this service. This sandbox forbids requesting an escalation. The fake host does not implement the DOM or input and cannot substitute for that evidence. Consequently the requested full head-to-head run and winner remain blocked. The fake host's unsupported page methods intentionally throw rather than manufacture success.

## Reproducing the comparison

This historical experiment depends on a separate reviewed implementation and a pinned Nanobrowser checkout. The [current control checks](../control-comparison/README.md) cover the maintained implementation.

For the historical fixture, set `REVIEWED_CHECKOUT` to the reviewed source checkout and `NANOBROWSER_CHECKOUT` to a clean Nanobrowser checkout at `19dc8e8a9be6ed06c0ef9ec7de8d84bf6a88c458`. Install the workspace dependencies and put `tsx` on your path. Start from the repository root with a fresh fixture directory.

```sh
(
  set -eu
  fixture=/private/tmp/t3-c2-fixture
  mkdir -m 700 "$fixture"
  mkdir "$fixture/reviewed" "$fixture/nano" "$fixture/node_modules"
  reviewed=c11def21ec6f59c3e5a0d5c226e428d9782f7a7e
  for f in browser-control.ts chrome-debugger.ts cursor-overlay.ts policy.ts protocol.ts; do
    git -C "$REVIEWED_CHECKOUT" show "$reviewed:packages/browser-control-extension-core/src/$f" > "$fixture/reviewed/$f"
  done
  git -C "$REVIEWED_CHECKOUT" show "$reviewed:packages/desktop-app/src/main/browser-control/bridge.ts" > "$fixture/reviewed/bridge.ts"
  cp -R "$NANOBROWSER_CHECKOUT"/src/browser-control/{core,protocol,probe} "$fixture/nano/"
  ln -s "$PWD/apps/server/node_modules/zod" "$fixture/node_modules/zod"
  printf '{"type":"module"}\n' > "$fixture/package.json"
  tsx agent-native/chrome/control-parity/fixture.ts
)
```

The bridge uses a type-only protocol import. This fixture checks the policy and bridge results described above. The browser comparison remains incomplete.
