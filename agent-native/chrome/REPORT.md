# Chrome track report

> **Current state (2026-11-01, supersedes the first-pass notes below).** The sections
> after this note are an early, retained first pass and no longer describe the tree.
> The shipped implementation is:
>
> - C0–C7 and C11 are implemented, reviewed and merged; C8–C10 landed against the real
>   root seams and are re-proven below.
> - C2 has a winner: `control-comparison/DECISION.md` selects the guarded reviewed core.
>   `control-comparison/verify.ts` passes all 18 rows; `control-parity/` is the earlier
>   partial exploratory fixture and is not the decision record.
> - Control lives in `control/`; the extension in `extension/` (WXT 0.21.5, no agent or
>   LLM layers); the native host and desktop owner in `native-host/` and
>   `../desktop/browserBridge.ts`; normal-Chrome tools in `../mcp/chrome/`.
> - Proofs re-run on landed root 2026-11-01: `desktop-proof.ts` 8/8 pass
>   (`receipts/c8-landed-root/receipt.json`); `proof.ts` capture run 18 pass plus one
>   unmeasured real consent-dialog row (`receipts/proof-landed-root-pregrant/`).
> - Fixed in this pass: `proof.ts` now removes the manifest key from its synthetic copy
>   so Chrome derives the path-based fixture id it asserts, matching `desktop-proof.ts`.
>   Without it the keyed shipping manifest made the harness fail `Extension ID mismatch`.
> - Still not measured anywhere: the first-time capture consent dialog, a manual
>   desktop-shell approval click, and any real account/profile use.

## Outcome

C0 is implemented; C1 has a buildable MV3 skeleton but remains incomplete as a product; C11's prior checker is retained and passes. C2 is incomplete, with no winner. C3–C7 are not implemented. The extension is **not ready to install or use**: the popup and side panel display connection placeholders only. There is no host pairing, inventory, app surface, Clips recorder, control transport, or chat. Nothing was installed into Chrome or run in a browser. No API key, account, credential, environment file, ordinary browser profile, GUI, Git mutation, push, or deployment was used.

## C0 and provenance

The locally acquired Nanobrowser checkout resolves to commit `19dc8e8a9be6ed06c0ef9ec7de8d84bf6a88c458`. Its `LICENSE` was copied byte for byte to `LICENSE-Nanobrowser`; SHA-256 is `c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4`. No upstream NOTICE was present in the acquired checkout; our `NOTICE` attributes the source. `baseline.json` and `scripts/check-chrome-baseline.ts` fix the commit and license digest. The test checks an altered and a missing license.

Exact retained Nanobrowser files, unmodified reference copies:

- `upstream/nanobrowser/wxt.config.ts`
- `upstream/nanobrowser/src/ui/manifest-permissions.ts`
- `LICENSE-Nanobrowser` (upstream `LICENSE`)

The extension's `wxt.config.ts` and `src/ui/manifest-permissions.ts` are adaptations of the first two, not unchanged files. No Nanobrowser agent, LLM, control, artwork, or UI source was retained in the extension. This is a minimal skeleton derived from its WXT configuration and permission split, not a claim that its browser-control implementation was adopted.

## C1

`extension/` builds a Chrome MV3 extension with WXT 0.21.5. The manifest has optional HTTP(S) host access and the split optional permissions; it has no install-time host permissions. `debugger` remains required: Chrome's current permissions documentation lists it as ineligible for optional permissions. The two HTML entrypoints are placeholders. There is no background worker. The code and build do not yet implement runtime permission requests. The source checker detects forbidden agent/LLM directories, provider credential field names, and provider-specific host permissions in the built manifest; its fixture demonstrates detection. It is a targeted guard, not a proof that every possible credential or model integration is absent.

WXT's registry version was checked with `npm view wxt version` (0.21.5). The upstream package's postinstall is `wxt prepare`; WXT package scripts were inspected, and the new package was installed with `--ignore-scripts`. Its own package has no install lifecycle scripts. Transitive install scripts were not individually reviewed and did not run. WXT's official manifest documentation and Chrome's official permissions and content-script documentation were consulted. Dynamic registration is a possible mechanism for optional host access, but recording across navigation has not been implemented or verified.

## C2: unresolved gate

`control-comparison.json` records the required task, safety, and latency criteria and both candidates. The labs reviewed core has an exact-origin command policy, bounds, task ownership and stop paths in source. Nanobrowser has a separate controller and navigation guard with a site-oriented policy. Those observations do not demonstrate equivalent authenticated leases or behavior on navigation. The existing reviewed-core test run reported 10 files and 300 tests passing; it was not a head-to-head parity run. The criteria file was written after this exploratory test run, so that run cannot count as a predeclared comparison. Neither candidate was run through the required common fixture; no latency measurement or row-by-row parity result exists. No winner is selected and no control code has been ported. Per the track's safety gate, dependent implementation must not be described as working until the comparison passes; if neither meets the bar, stop with the results.

## C3–C7 and Root integration

No nonce pairing or real host chat is wired. In particular the placeholder does not create a second chat store. Inventory descriptors, sticky state, surface capability enforcement, and Clips remain unimplemented. No permission or recording behavior has been exercised. Root should not wire these placeholder pages into a shipping shell. After C2, implement the host's authenticated O24 context and nonce handshake, then inventory, popover, first-party capability enforcement and recorder in order. C8–C10 are outside this assignment and require Root-owned seams and separate work. No shared files were changed.

## C11

`DISPOSITION.md` and the preexisting TypeScript scanner and behavioral test were preserved. The live scan listed four manifests, including the corpus copy. It validates a manifest-key-derived ID but cannot independently validate IDs assigned by the store; two remain explicitly unverified. No listing was changed.

## Commands and results

- `node --test agent-native/chrome/scripts/check-chrome-baseline.test.ts agent-native/chrome/scripts/check-extension-source.test.ts agent-native/chrome/scripts/check-extension-disposition.test.ts` — 3 passed.
- `node agent-native/chrome/scripts/check-chrome-baseline.ts` — passed.
- `node agent-native/chrome/scripts/check-extension-source.ts` — passed after build.
- `node agent-native/chrome/scripts/check-extension-disposition.ts /Users/steve/Projects/re/labs-wt/packaging-integrator` — passed, four manifests listed.
- `npm install --ignore-scripts --no-audit --no-fund --cache /private/tmp/t3-chrome-npm-cache --prefix agent-native/chrome/extension` — passed.
- `npm run build --prefix agent-native/chrome/extension` — passed; output is ignored under `.output/chrome-mv3`.
- Framework's `vitest run` for reviewed-core test paths, `--maxWorkers=2` — reported 10 files and 300 tests passing; not parity evidence.
- Initial `npm view wxt version` failed with EPERM on the ordinary npm cache; retry with the isolated cache passed. The initial WXT documentation URL returned an internal error; official search located the current manifest page. An initial comparison-file write used the wrong working directory and failed; the file was then written in the owned tree. No state outside the authorized roots was changed by these failures.

The previous report's two upstream acquisition failures were resolved by Root's supplied checkout; no new acquisition was performed. The instruction forbidding Git mutations prevented fetching `origin/main`; existing `HEAD..origin/main` count was 0 against the locally available ref and is not evidence of a fresh fetch.

## Follow-up implementation (C3–C7)

This follow-up preserves the baseline, license, previous skeleton and unresolved C2 comparison. It adds independent protocol and UI work, but **does not complete C3–C7 end to end**. No authenticated host transport exists in this checkout, so the extension cannot pair with a real workspace yet. No control layer was selected or connected. The UI says Chrome control is unavailable. No browser, recording, profile, account, credential or GUI was used.

Changed/added paths:

- `protocol/bridge.ts`: a 256-bit random nonce and one-shot pairing validation with authority, workspace, account epoch, revocation generation, sender origin and bounded expiry. It validates and freezes a host-pushed inventory, permits only same-authority first-party relative app paths, rejects duplicate IDs and allows only `clipboard-write` as a declared capability.
- `extension/src/host.ts`: host adapter using an injected Chrome-compatible session storage area; serializes pairing, inventory and revocation calls, removes state when beginning/revoking, and rejects stale scope. This adapter is not yet registered in a background service worker or connected to a host.
- `extension/src/view.ts`, `extension/src/popover-state.ts`, `extension/src/style.css`, and `extension/entrypoints/{popup,sidepanel}/{index.html,main.ts}`: grid, scoped sticky selection, back, sandboxed app frame with declared allowlist, chat frame, expiry handling and visible unavailable states. Inventory and chat are shown only while stored session validation succeeds.
- `extension/src/host.test.ts`: fake storage behavior checks for nonce forgery/replay, sender, expiry, context changes, revocation, inventory validation and immutability, and popover selection.
- `REPORT.md`: this update.

### Root wiring request

Supply an authenticated transport and trustworthy O24 context from the host; do not accept these fields from a webpage, app iframe, selected UI, or model. Instantiate one `HostBridge(chrome.storage.session)` in the extension's background lifecycle. Call `begin(context)` only after authentication, deliver its nonce over that same authenticated connection, and call `accept(response, verifiedSenderOrigin)` for its matching response. Call `pushInventory` only on authenticated host pushes; call `revoke` on disconnect, logout, account or workspace changes, and revocation-generation changes. Pending state is intentionally in memory and is lost on service-worker restart; Root must define reconnection/re-pairing. The response's chat path and app descriptors currently must be relative to the authority origin. The host must be configured to allow extension framing and must implement its end of this protocol. This adapter does not itself authenticate a transport, establish a connection, register external messages, or prove a host is first-party. The session expires after at most two minutes and needs a host renewal flow. Root must review that design and its lifecycle before shipping. No shared upstream seam was edited.

Capability enforcement is limited to a sandboxed iframe and the `clipboard-write` iframe permission. There is no app-to-extension capability RPC and no way to request another capability. C2 remains a prerequisite for any browser-control wiring; no browser commands or agent-supplied JavaScript are implemented. The current protocol represents one workspace session at a time, not concurrent connected workspaces.

### Clips assessment

Inspected the local first-party Clips source and package. Its recorder spans background, content scripts, offscreen document, overlays, permissions and tests, with static broad-host registration and additional shared dependencies. A safe optional-host permission port, especially recording across navigation and conflict with the unresolved control owner, was not achievable in this bounded pass. No recorder code was copied, no permissions were requested, and no recording was run. Clips may appear only if the authenticated host pushes a qualifying first-party app surface; this is not the native recorder. C7 remains open, including its permission and recording tests.

### Checks and limits

- `node --test agent-native/chrome/extension/src/host.test.ts agent-native/chrome/scripts/check-chrome-baseline.test.ts agent-native/chrome/scripts/check-extension-source.test.ts agent-native/chrome/scripts/check-extension-disposition.test.ts` — six tests passed.
- After the final host serialization change, `node --test agent-native/chrome/extension/src/host.test.ts` — three tests passed.
- `npm run build --prefix agent-native/chrome/extension` — passed with existing WXT 0.21.5; no dependency added or changed.
- `node agent-native/chrome/scripts/check-extension-source.ts` — passed.
- One initial test command failed because Node's TypeScript strip mode does not support constructor parameter properties; changed the constructor and reran successfully. Build succeeded on both runs.
- No real client/UI verification, end-to-end host pairing, Chrome permission test, Clips test, control parity test, or recording was performed. The fake-storage tests do not prove browser rendering or host authentication. There is no proof that a deployed host permits iframe embedding. Preserve these limitations when integrating.

## C2 follow-up: partial common fixture

C2 remains **incomplete; no winner**. The predeclared criteria in `control-comparison.json` were in place before this follow-up. Added `control-parity/fixture.ts`, `README.md`, and `result.json`. The fixture invokes the actual reviewed service at labs commit `c11def21e` (extracted with `git show`) and the Nanobrowser controller at `19dc8e8a9be6ed06c0ef9ec7de8d84bf6a88c458`, against fake tab and CDP hosts sharing a URL and command recorder. It is an exploratory partial fixture, not the required complete common comparison.

| Criterion                                                    | Evidence in this run                                                                                                                                                                                                                           |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity                                                     | Both returned tab 1; reviewed attached to the debugger, Nanobrowser listed its shared tab. These are different operations.                                                                                                                     |
| Exact-origin veto                                            | Reviewed rejected the subdomain before CDP. Nanobrowser reached navigation but the fake page lacks `goto`, so its failure is not evidence of a veto. Its source policy uses domain matching; this run does not establish fail-closed behavior. |
| Authenticated lease                                          | A different reviewed task ID was refused; the Nanobrowser session listed its tab. Neither probe exercises authentication or the actual transport lease.                                                                                        |
| Stop                                                         | Reviewed returned detached and Nanobrowser released the session's tab. Attachment teardown equivalence is unproven.                                                                                                                            |
| Observe, click, type, navigate, inactive tab, scroll, bounds | Not exercised in the common fixture.                                                                                                                                                                                                           |
| Latency                                                      | One diagnostic timing and CDP count per attempted row are in `result.json`. The operations and fake host coverage differ, so the numbers cannot rank the candidates.                                                                           |

No reviewed core was ported: the condition for doing so has not been met. To finish integration, implement a shared realistic fake Chrome/CDP or isolated headless browser for every row, exercise both actual adapters and authenticated lease lifecycle (including revocation and wrong scope), verify origin changes and bounds, and evaluate identical effects and command counts. Only select and port a winner if it passes the predeclared task and safety bar; then retain MIT attribution and expose a clear interface. Root must provide authenticated O24 context and transport rather than treating a model-supplied task ID or selected tab as authority. C3–C10 remain subject to the earlier limitations.

Commands and exits for this follow-up:

- `git fetch origin main` — exit 255: sandbox denied `.git/FETCH_HEAD`. This was attempted before noticing the explicit no-Git-mutation instruction; no fetch occurred. `git rev-list --count HEAD..origin/main` separately returned 0 using the existing local ref, whose freshness is unverified.
- `git status --short` — exit 0; peer modifications and untracked work were present and preserved.
- `git rev-parse HEAD` in Nanobrowser — exit 0, pinned commit above. Labs working checkout was at `38e90601b9122cb498c115033f1e16295090f4ac`; the reviewed source was extracted from the requested commit using `git show`, not read from that checkout's HEAD.
- Source staging in `/private/tmp/t3-c2-fixture` — exit 0; reused the existing `tsx` and `zod` installations, with no install or dependency changes.
- First fixture invocation — exit 1: staged TypeScript was interpreted as CommonJS, preventing the named import. Added a temporary module-type package file.
- Second fixture invocation — exit 0; output captured in `control-parity/result.json`. The Nanobrowser navigation row failed inside the fixture because `page.goto` was not emulated. This is a second failed attempt to establish that row, so it was not retried or reported as a candidate failure.
- Inspection commands included two unsuccessful `rg` calls against paths relative to the wrong checkout (exit 2); they made no changes.

No real account, credential, env file, browser profile, GUI, signing, push, deployment, or extension installation was used. No shared seam or `extension/**` path was edited in this follow-up. The temporary staged sources remain under `/private/tmp/t3-c2-fixture` for inspection.
