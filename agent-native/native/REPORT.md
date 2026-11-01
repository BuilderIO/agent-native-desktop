# Native track report

## Scope and evidence

Labs pin: `c11def21ec6f59c3e5a0d5c226e428d9782f7a7e`. N0 inventory is in `INVENTORY.md`, with 129 object IDs in `inventory.json` and `inventory.txt`: 115 extension files, 11 capture-helper files, and three contract files. N1 ports the 13 capability IDs and the existing desktop manifest's fields and validation constraints into `manifest.ts`, with no new dependency. N9 accepts `chrome` and `mobile` extension declarations as arrays of `{id, version}` and strips them at the desktop dispatch boundary. This reserved shape is a new local proposal, not a field present in the pinned labs contract. The desktop boundary rejects non-first-party apps; it is not a permission broker and does not itself grant capabilities.

N2 supplies an injectable lifecycle library: concurrent starts coalesce, readiness requires the injected helper's token authentication, failure cleans up, and close aborts startup and stops the helper. A 256-bit random token is generated per startup. `context.ts` defines the O24 caller fields and rejects absent or changed context, aborting in-flight work on a source notification and suppressing stale results. This is a trust boundary: the shell's authenticated broker must supply and reliably signal changes; these strings do not authenticate anyone. The pre-existing proof `adapter.ts` is unchanged and its three-field identity is insufficient for O24. No OS process, recording, permissions dialog, app or account was started. N3 was not attempted.

## Changed paths

- `agent-native/native/INVENTORY.md`, `inventory.json`, `inventory.txt`
- `agent-native/native/manifest.ts`, `context.ts`, `host.ts`, `index.ts`, `native.test.ts`
- `agent-native/native/licenses/core.LICENSE`, `licenses/shared-app-config.LICENSE` (exact pinned copies)
- `agent-native/native/REPORT.md`

Existing `adapter.ts`, `adapter.test.ts` and `assets/icon.png` were already staged and were not modified by this task. No shared seam files changed. No Git mutation, push, deploy, credentials, global config, or GUI operation. No `origin` remote exists in this checkout; the required origin fetch was not performed because this worker is explicitly prohibited from Git mutation.

## Verification

- `node --test agent-native/native/adapter.test.ts agent-native/native/native.test.ts`: first run exit 1 because Node's strip-only TypeScript mode rejects a constructor parameter property; changed it to an ordinary property. Second run exit 0, 9 tests passed. Tests exercise manifest behavior, rejection and reserved stripping, first-party boundary, token propagation, single spawn, startup failure and cleanup, close during startup, and revocation of each context field. They use fake helpers only.
- Node inventory count assertion against `inventory.json`: exit 0; 129 entries, including 115 extensions and 11 capture-helper entries.
- `git show c11def21e:packages/core/LICENSE | cmp - agent-native/native/licenses/core.LICENSE` and equivalent shared-app-config comparison (with `git -C` pointing to labs): exit 0.

## Limitations and exact Root wiring

1. Root must review the proposed reserved Chrome/mobile declaration shape and integrate `parseNativeManifest` at the actual untrusted app-config intake. Root must derive first-party status from the trusted app registry, never app-supplied data, before calling `desktopManifest`. Wire the capability router and permission broker separately, enforce declared `uses` and grants at every invocation, and add grant/deny tests there. No runtime consumer is wired here.
2. Root must supply `CallerContextSource` from authenticated connection authority, workspace, signed-in account and account epoch, session, run, target and revocation generation. Emit synchronously on logout, account/workspace/run/target changes and revocation. Wrap native operations in `withCallerContext`, honor its abort signal, and do not accept identity from a model or selected UI values. Missing context is typed `unavailable`. Integrate the existing proof adapter only after replacing its weaker three-field trust boundary.
3. Root must implement a real `SpawnHelper`: create a private 0700 socket directory, refuse replacement of a live socket, supervise only the child it spawns, pass the token over a private channel and perform a real authenticated handshake. The pinned Rust capture helper and host do not implement token authentication; do not attach them to this API as if they did. Define shutdown escalation and timeout for a non-cooperative child and test it with an actual isolated helper before production use. `NativeHelperHost` itself cannot guarantee process exit if injected `stop` hangs or fails.
4. Root may then instantiate `NativeHelperHost` at desktop boot and await `close()` in the existing quit lifecycle, with startup failures surfaced to the user. The library is not currently mounted and no real-process or packaged-app test was run. N2's real spawn/quit and handshake checks remain unverified; N3 permission adapter and UI remain outstanding. No claim is made that native features work end to end.

## Follow-on N3, N4 and N8 adapter work

Scope: owned `permissions/index.ts`, `permissions/PermissionsPage.tsx`, `computer/index.ts`, `computer/fixtures/fake-helper.cjs`, `clips/index.ts`, `features.test.ts`, and exports in `index.ts`. Existing proof `adapter.ts` and `adapter.test.ts` remain untouched. No dependency was added. Labs inspection used `git show c11def21e` for calendar and Tauri; the labs checkout HEAD is `38e90601b9122cb498c115033f1e16295090f4ac`, so its working tree is not evidence of the pin. The Clips `clips://open` route was verified in `templates/clips/app/lib/capture-install-options.ts` at the pin.

N3 exposes read-only Electron media states, T3's accessibility check and `MacPermissions.showHelper` integration seam for the three existing MacPermission values, and the pinned capture helper `calendar.read.status` response. Unknown, unavailable, not-determined, restricted and denied remain distinct where the underlying API provides them. Full Disk Access has no read API here; accessibility false is unknown rather than asserting denial. Grant help delegates existing permissions to the T3 helper and opens the macOS settings pane for microphone, camera and calendar; neither operation is invoked by the tests. The owned page accepts per-app permission rows; the caller must derive them from trusted manifests and supply status refresh and error handling. This is not a grant broker.

N4 implements a line-delimited MCP stdio client with OCU's required proxy, visual cursor and read-back switches off, protocol initialization, list and allowlisted calls. The executable and isolated config path must be supplied by the trusted host. Every call needs the authenticated O24 source and an explicit authorization callback; missing context is unavailable, refusal rejects, and context changes suppress stale results and terminate the subprocess during an outstanding call. Termination cannot undo an action already delivered. No fallback or toolkit is wired. OCU is not installed or run and no OCU version was added as a dependency. Do not register tools until the trusted broker can enforce approval, target, authority and revocation as specified by O24; the callback alone is not an authorization implementation. Root must supervise exit, recreate after revocation, and decide cancellation/concurrency policy. OCU actions can launch their target; the integration must constrain target and approval before dispatch. The stdio client has no request deadline, bounded response size or shutdown escalation and needs those before production exposure.

N8 sends only `clips://open` through an injected OS URL opener. The Tauri app handles cold-start and subsequent links and emits `clips:deep-link`; no return-link protocol to T3 was found or invented. Root must add the catalog entry, supply the trusted platform opener, handle unavailable companion errors, and verify the actual round trip. No recording or Clips process was launched.

Commands and exits for this follow-on:

- `git rev-parse HEAD` and `git rev-parse c11def21e` in labs: exit 0; values above.
- `git show c11def21e:packages/desktop-app/src/main/extensions/calendar-routing.ts` and `git show c11def21e:templates/clips/desktop/src-tauri/src/lib.rs`: exit 0.
- `git show c11def21e:templates/clips/app/lib/capture-install-options.ts | rg clips://`: exit 0.
- `node --test agent-native/native/adapter.test.ts agent-native/native/native.test.ts agent-native/native/features.test.ts`: exit 0, 12 passed; fake Electron services and an actual isolated stdio fake child exercise the protocol, safety switches, permission states, refusal and missing context. This fake is not the N2 authenticated socket handshake.
- `node --test agent-native/native/features.test.ts` after revocation handling: exit 0, 3 passed.

Runtime checks are **unmeasured**: no running app, GUI, packaged permission attribution, operating-system permission prompt, OCU, Clips, signing, or real account was exercised. N2's real private socket and token handshake remain unimplemented; the fake child uses private parent-child stdio only. N6/N7 were not ported: the permission contract is not yet mounted and the authenticated helper and capability broker remain unresolved. No Git mutation, fetch, push, deploy, credentials, environment files, normal profiles, or OS permission changes were performed. Existing peer work was left in place. UI verification was expressly prohibited by this task, so the owned page is not claimed as visually verified.

## Bounded integration follow-on

The owned route `_chat.settings.native.tsx` renders `NativeSettings`, which uses the existing PermissionsPage and an injected `NativeDesktopApi`. It lists trusted-host rows, refreshes status, and requests help only on a click; it renders unavailable without an injected desktop API. `ClipsAppEntry` uses the same API, reports opener failure, and can be mounted independently by the shell. The provider, route tree/navigation, and real host remain Root-owned and are not wired. `ROOT-BRIDGE.patch` contains the proposed small contract/preload surface and the exact remaining registration, handler, shell and boot work. It is deliberately a partial proposal, not an applicable complete patch. No capability, grant, app identity, or account authority is accepted from model text.

N2 now has `helper/process.ts` and an owned private helper bootstrap. A fresh 256-bit token travels over an inherited file descriptor, and host and child exchange role-separated HMACs over a child-generated nonce using private standard pipes. The child accepts one host proof, rejecting a replay. Startup has a deadline; close sends EOF and escalates to SIGKILL for the spawned child. The existing host and proof adapters are retained. The bootstrap is a real process but is **not** the labs capture helper: it implements no recording, calendar or capture protocol. No pinned source was copied. This does not establish actual capture-helper interoperability, packaged-path correctness, unexpected-exit recovery, or end-to-end runtime completion. The host must not expose native operations until those and the O24 broker/grants are implemented. The IPC bridge proposal is also not registered.

Verification: `node --test agent-native/native/helper/process.test.ts agent-native/native/native.test.ts agent-native/native/features.test.ts agent-native/native/adapter.test.ts` passed all 14 tests, including a real private child, concurrent start/close, wrong token and replay rejection. No GUI, app runtime, OS permissions, Clips, OCU, ordinary profile or credential was used, as requested. UI rendering and packaging remain unverified. N6/N7 were not ported in this bounded pass.

## Native settings and IPC integration follow-on — INCOMPLETE

The requested integration did not pass its acceptance checks. Stop after two dependency-install attempts. No app launch, GUI, normal profile, account, credential or environment file was used. No Git mutation, push, or deploy was performed; `origin/main` was not fetched because Git mutation was expressly prohibited. Existing peer source changes were not intentionally edited.

Changes in this follow-on:

- `agent-native/native/package.json`, `client.ts`, `server.ts`: proposed workspace exports, with existing React catalog dependency. `permissions/index.ts` no longer imports a desktop main-process type.
- `apps/web/package.json`, `apps/desktop/package.json`: workspace dependency declarations; lockfile was not updated.
- `packages/contracts/src/ipc.ts`, `apps/desktop/src/preload.ts`, `apps/desktop/src/ipc/channels.ts`: proposed typed native status/help/Clips bridge. The list result distinguishes a successful empty list from an unreadable registry.
- `apps/desktop/src/ipc/methods/native.ts`: proposed installer with main-window sender checks, enum decoding, injected trusted registry, read-only status, help and literal `clips://open`. It is not registered. The registry input must come from a trusted host, not renderer or model input. Calendar is unavailable without a real status provider. The new installer has not been typechecked or tested.
- `apps/web/src/components/settings/native/NativeSettings.tsx`, `settingsSearch.ts`, `SettingsSidebarNav.tsx`, `SettingsScopeSentence.tsx`: proposed settings UI and navigation. The generated route tree was not regenerated; the route is not operational until that happens. Rendering and typechecking were not verified.

Checks and failures:

1. `pnpm install --lockfile-only --ignore-scripts --offline` failed immediately: Corepack could not create a directory under `/Users/steve/.cache/node/corepack` (EPERM).
2. `./node_modules/.bin/vp install --offline --ignore-scripts` started, warned that the shared pnpm store could not be hard linked, and did not complete during the tool call. A subsequent inspection showed the root `node_modules/.pnpm` and `.bin` absent, and existing app links point into that missing store. The command was not deliberately terminated; its final exit status is unknown. This can disrupt other work in this checkout. Restore dependencies with the normal workspace setup after checking for any still-running install and coordinating with peers. Do not run competing installs.
3. Web and desktop typechecks, behavioral IPC tests, route generation and runtime verification were not run. No claim is made that the changes build or work.

Remaining work: restore dependencies and link the package/update lockfile; convert the existing helper and test fixture CJS source to TypeScript with CJS only generated at build time; implement a trusted manifest source and register `installNativeIpc` in root-owned boot; validate the proposed help path and errors; regenerate routes with the existing router generator; exercise sender rejection, invalid enum, unreadable versus empty registry, correct status and literal Clips dispatch with mocks and no OS prompts; run focused web and desktop typechecks. Review the current unverified implementation for type errors and settings search coverage. R11 remains open for Steve; no packaged or real Clips check was attempted.
