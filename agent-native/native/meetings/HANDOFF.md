# Meeting Notes desktop host integration

## Recording from an app note

The sandboxed app preload exposes `window.agentNativeMeetingRecording` with
`start(noteId)`, `stop(noteId)` and `status(noteId)`. Each returns a snapshot with
`state` and `active`. A snapshot for an owned active native capture also includes
`clientRecordingId` when available. The host accepts only the current Meeting
Notes guest main frame, its selected authenticated session and the uniquely open
note's ID.
`start` uses the menu's existing permission and native-helper recording path.
`stop` cannot finish another note. A rejected start or finish must remain a
visible retryable failure; never fall back to browser capture after rejection.

Enable the off-record control only with a recording snapshot that includes
`clientRecordingId`. Pass that snapshot's ID to
`requestOffRecord(noteId, expectedClientRecordingId)` when clicked. Desktop
rejects requests with a missing or stale ID before creating a prompt or holding
uploads. Pass the notice's `offRecord.id` to `respondOffRecord(noteId, id, action)`.

The hosted note's recording control must use this bridge when present, poll
status while active, and use browser recording only when the bridge is absent.
Native recording persists when navigating away from the note. The note's server
recording and transcript queries continue to supply durable state and segments.
Bridge availability and unit tests do not establish installed capture success;
that requires a note-page start and non-zero helper frames in the signed build.

The owned controller is exported from `@agent-native/native/meeting-desktop-electron`. The integrator owns the existing desktop native host and shell mounts. This track does not edit those shared seams.

## Wiring

1. Import `bootMeetingDesktopElectron`. Install after Electron ready with `electron`, the packaged own tray icon, `executable` capture helper, isolated `stateDir`, the existing Meeting Notes beta origin and trusted session selector. Pass `selectedNoteId` for compatibility; the new default recording path calls `startNew` and does not consult it.
2. Supply `permissionGranted` as a read-only check of the permissions needed by detection/capture: microphone, system audio/screen recording and Accessibility. It must return false for denied/unknown; it must never request grants. The existing Permissions settings remain the place the user explicitly grants access. Keep detection off until the user enables it.
3. Pass trusted shell callbacks: `openNote(id)` opens `/meeting/<id>` in the Meeting Notes app, `openNotes` opens its home, `openSettings` opens native Permissions, and `openQuickChat` invokes the shell-owned chat input (or Quick Prompt once that slice lands). No new chat store or provider engine is introduced.
4. Existing recording commands should use this controller's `startRecording` and `finish`, so there are not two simultaneous capture controllers. `newNote` creates a private note without recording. New note creation uses the existing `create-meeting-note` action. It is deliberately never retried automatically after an ambiguous write failure.
5. `enable()` starts the permission-approved detection host and a dedicated tray. Calendar reads use `list-meeting-calendar-events`, in the same authenticated app session, once at enable and every60seconds. The action uses bounded pages100 and reports unavailable past20pages. Historical entries are skipped; at most200upcoming items reach the helper. This does not import credentials or Google calendars: events must already exist in the Meeting Notes workspace. `refreshCalendar()` is available after event changes; `updateCalendar` accepts already authorized mapped snapshots for another trusted source.
6. A detected call or scheduled meeting shows an ask-to-record notice. Both strong and browser-process evidence require an explicit click. Accepting creates a private note and starts existing chunk capture. Native/browser identity is exact; unrelated end events do not finish a recording. A matching native/browser call-end signal finalizes capture after a five-second grace period; detecting the same call again cancels the stop. Calendar time alone does not end capture. Five minutes of continuously observed silence on both enabled audio sources also finishes through the same controller; missing level samples reset that silence period. A detector failure clears its notices and reports unavailable but preserves active recording; calling enable again retries detection for the same owner. Microphone abstention releases deduplication without treating the call as ended.
7. Call `revoke()` immediately on any logout, account/workspace switch or permission revocation, alongside existing cookie invalidation. Call `dispose()` and await it before quit. Revocation discards capture for the old account. Normal dispose first finalizes or suspends recoverable audio, then removes tray/windows/notices and stops its own helpers/timers. Temporary authentication unavailability pauses capture and exposes Retry finishing; a successful retry finalizes the same journal. Do not reuse a revoked surface; `enable()` creates a new one after cleanup.
8. Hot corner is off by default: call `setHotCorner(true)` only after enable and explicit user choice. The adapter samples the cursor without reading other apps; revoke/dispose clears polling. Quick Chat delegates to the shell; it does not implement a parallel conversation. Supply optional `submitQuickChat(prompt)` to forward the input to the current trusted T3 composer/turn command. When supplied, the local window renders an input form and retains the prompt on failed submission; without it, the surface explicitly remains an Open Chat launcher. The input is focusable only for a user click; it never focuses itself.
9. App menu and global bindings are shell-owned: route New Note (`CommandOrControl+Shift+N`) to `newNote`, and the shell-owned Quick Chat/Quick Prompt binding to `showQuickChat` when `submitQuickChat` is wired, or directly to the shell chat callback otherwise. Use the shell shortcut registry to detect conflicts; do not register a second competing global handler.

The `backgroundProof` flag keeps owned windows hidden while permitting offscreen captures. Every normal show uses `showInactive`; no foreground call is introduced. Keep the daily app and other proof profiles/processes untouched.

## Proof and limits

The targeted tests cover new-note action shape, failed/ambiguous creation without retries, complete synthetic microphone/system chunks and finish, owner replacement races, stale notices and browser/native end discrimination, permission refusal, helper disconnect, calendar end, tray/actions and lifecycle. The helper emits distinct detected/ended JSON-RPC notifications; unknown microphone status abstains instead of ending a call. Synthetic helper/processes are test-only.

A separate packaged harness proves real tray/menu objects, six hidden unfocused local windows and navigation action dispatch. The controller integration harness uses synthetic detection/flow and real Electron windows/tray. These do not establish live-call behavior in the main product. After host wiring, rerun the main packaged app using its isolated profile, with fixtures explicitly labeled; then perform the live permission check with Steve.

No screen has a visual fidelity claim. Desktop source dimensions/palette were inspected, but no matched original desktop capture or style-score target is available here. Record a score or its failed/unavailable reason for each changed screen at closeout.

## One manual check after wiring

Set `newNoteTitle: "QA test meeting desktop-r2"` on the isolated QA controller before any live test, so every created note is tagged from its first write. In the isolated test app, Steve must sign in to Meeting Notes, enable microphone/system audio and Accessibility for this app identity in System Settings, then enable detection. Start a real call, accept the recording notice without opening a note first, speak synthetic `QA test` content, and end the call. Confirm automatic stop after the call-end grace period and finish/transcript in the new private note, then delete the run's tagged test note. Separately put a private `QA test` event in the app's calendar source and verify reminder/start/end. No invites or notifications to anybody. Retain no real call audio in test evidence.

The virtual-camera/webcam helper is deliberately not started. It may require an Apple-approved system extension and a separate permission decision. Other auxiliary surfaces remain cataloged in the atlas; no complete desktop replication claim is made.

## Known service and acceptance gaps

`create-meeting-note` does not acknowledge a client idempotency key. The client does not automatically retry that write. A committed response lost in transit can leave an unreferenced private note, and an explicit user retry can create another; this remains a service limitation, raised to the Meeting Notes app owner. Do not claim exactly-once note creation until the action accepts a client UUID and returns same-owner readback on conflict.

The broader helper socket suite contains an unchanged response-token expectation failure. Changed watcher/end/abstention tests and the actual authenticated socket in the packaged fixture pass; the broad suite is not claimed green. All original visual states and advanced auxiliary surfaces remain atlas gaps.

## Auxiliary window adapters

The same `meeting-desktop-electron` entry exports `bootMeetingAuxiliary`, `bootMeetingImagePreview` and `bootMeetingPermissionSpotlight`. Pass optional `auxiliary: { actions, isOwnerCurrent }` to `bootMeetingDesktopElectron` to get its `.auxiliary` API and automatic listening-state/revoke/quit handling. Install the standalone preview and spotlight with the existing Electron BrowserWindow factory and a fresh shell-owned account/workspace generation. Use a binding valid before detection is enabled so denied-permission guides remain reachable. Revoke all three on account/workspace changes and dispose them on quit; never retain callbacks from a previous generation.

- Feed permission snapshots from read-only checks. `openPermissionSettings` is an explicit click callback to the existing Permissions settings; `recheckPermissions` reads new status, then renders it. Unknown and denied do not authorize detection/capture. No guide grants anything or starts capture.
- Presence participants, permission-needed state and notes-request eligibility must come from authenticated existing services/native evidence. Supply a stable `contextId` for the current meeting and reuse it for participant refreshes; change it when the call changes. The optional request callback receives that captured ID and delegates to the existing service, with the same owner/context check at its write boundary. Dismiss and Collapse remain in effect when a request settles. A fixture participant list is not live presence detection. Snooze is limited to the four displayed intervals and must use the existing user's settings store.
- Feed screen sharing and requested protection from observed host state. The adapter does not watch the screen. Electron's content-protection flag does not guarantee exclusion from every operating-system capture path; do not present it as such.
- For an image preview, call `show(pngBytes, anchorBounds)` with the host's own `capturePage` result. Supply the display work area matching that anchor. Only PNG bytes are accepted; no remote URL, file path or original artwork. Supply Electron `nativeImage` in the preview options: images over the inline transport budget are resized to the display fit before encoding. Image decoding must complete before the window can appear. Hide when the owner note/window changes.
- For a settings spotlight, use `watchMacSettingsWindow` from the existing desktop permission service only while the user-requested guide is open. Pass the current display bounds and observed frontmost settings bounds to `show`; pass null or hide when Settings is not frontmost. Dispose the watcher and overlay together. This track does not open System Settings or start that watcher unattended.
- Accessibility, listening and local status notices consume trusted host snapshots. The accessibility rectangle can follow the existing native focus observer once permissions are granted; fixture coordinates prove placement only.

Permission drag-to-Settings continues to use the existing native permission helper. A local instruction card/spotlight alone does not implement drag export. Notification-provider payloads, answer/citation services, remote demo content, parented child-window policy and quit confirmation remain shell-owned integration work; local text notices do not prove those flows. No webcam helper or system extension is started.

The host must pass its injected `HostProcess.Platform` value as `platform` to the Electron adapter and standalone preview/spotlight factories. On macOS this enables panel windows, fullscreen-workspace visibility and the appropriate window level without changing process activation. An omitted platform retains the portable window configuration. The isolated packaged fixture checks native panel/workspace flags and internal scroll bounds with injected macOS platform; real host data and reference scoring remain pending.

## Unified menu bar mount

Use `bootMeetingMenuBar` and `createMeetingMenuSession` from the existing Electron entry. Replace the shared host tray with this owner; pass `trayFeed: menuBar.meetingTray` to the meeting adapter and `trayFeed: menuBar.calendarTray` to the Calendar adapter. These are reusable feeds with `release()`, never a borrowed native Tray. Only `menuBar.dispose()` destroys the actual tray. The authenticated session controller supplies meeting data; feature-local debug menus are superseded. Put Voice actions into `setVoiceMenu`; pass only genuinely available update actions to `setUpdateMenu`. No update destination is configured here.

Start the menu session after app-ready with the trusted workspace's Meeting Notes BrowserSession even when no guest pane exists. The desktop host now resolves this session before a guest exists, using the saved app scope or canonical local environment identity. Missing identity waits unavailable; malformed saved bindings fail closed. Invalidate synchronously on workspace/account/session changes and dispose on quit. The home action uses `includeConnected=true`, bounded time-window/paging and explicit provider health; it never reads the standalone Calendar app's session. No OS Calendar permission is required for that service read.

Supply `detectionPermissionGranted` separately from capture permission. Granted passive detection enables automatically; unknown/denied access gets a fix row. Permission status probes must remain nonprompting until an actual capture/fix action. `requestPermissions` opens the existing current-owner guide; no startup prompt. Wire `startRecordingNote(id,event)` to the host's first-need microphone/system access flow and then `meeting.startRecordingNote(id,event)`. This validates note access before starting the helper, without opening a pane first. New Note invokes it after creating/opening a note; highlighted event clicks invoke it after join and the calendar-note action. Other events open notes without capture. Keep unavailable callbacks explicit; never silently treat opening a note as recording.

The shared host alone resolves the current workspace's app partition, opens settings at the app calendar page, joins approved conference links through its existing external-navigation policy and handles updater/quit policy. The shared host mount is implemented separately from the native adapter. Its normal packaged boot must exercise the real menu and app session; native-only fixtures do not establish that wiring. Real grants and calls remain separate checks. The native system menu cannot receive a style score without a matched reference/export.

The desktop host owns one menu bar item and supplies both feature feeds. Its application-menu New Note uses the same direct-note capture path as the menu bar. Passive detection starts independently of capture grants. A user recording demand from either the menu or a detector notice invokes the permission helper and rechecks the original session and identity. Native panels are registered as auxiliary windows so they cannot become the shell fallback. The background resolver retries within the host scope while the local backend initializes; shutdown interrupts it before disposal. No connected-web-calendar read asks for a native Calendar grant.

## Live recording widget

The existing desktop adapter now consumes the flow's `onRecordingNote` callback,
so both new-note and existing-note capture populate a recording-bound live rail.
No shared shell mount is needed. The rail expands a recent transcript, reads only
through the existing session-authenticated note/transcript actions, and opens the
recording note. It reads every five seconds while recording, skips unchanged
renders, aborts on stop/revoke, and exposes unavailable/retry honestly. Transcript
pages remain bounded and cached offsets recover when segments are removed.
`refreshLiveNote()` joins an in-flight read and is available for explicit refresh.

Local packaged fixtures use synthetic capture/detection and an isolated account.
Real capture and comparison with the reference desktop remain separate acceptance
checks; neither is proved by hidden native panels or local action responses.

## Meeting setup and native prompts

The Electron adapter now uses the supplied host's `Notification` constructor for
calendar/call recording offers. No shared-shell edit is needed: the existing
host spreads Electron into that adapter. The banner click takes the same guarded
recording path as the local prompt. It is single-use and closes on notice
replacement, meeting end, recording start, revocation and disposal. Hidden proof
mode never sends OS notifications. A native delivery failure reports a generic
error and leaves the local prompt usable.

For the setup card, supply the optional `setup` adapter to
`createMeetingDesktopHost`. Its `read()` returns `{ calendar, notifications }`:
calendar is `connected`, `not-connected` or `unavailable`, and notifications is
`granted`, `denied` or `unknown`. This is connection state, separate from native
Calendar permission. Derive calendar state from the authenticated existing
`list-meeting-calendar-events` action's providerState: a missing connection means
not-connected; partial/failed reads mean unavailable. Never infer a connection
from an empty event list. Use the current workspace's selected session.

`connectCalendar(isCurrent)` must check the supplied guard and open the existing
`/settings/calendar` app route. `enableNotifications(isCurrent)` must check the
guard before requesting native access, and check again after awaits. `read()`
must query actual OS authorization; `Notification.isSupported()` only means the
platform supports notifications. Keep unknown until a real check returns.
Permission probing never initiates a grant. The existing explicit Meeting access
menu can continue to call `showPermissions()`; when setup is supplied, that method
also displays connection and notification status. Recheck reads fresh state.
The setup action retains a generic error and retry after rejection, coalesces
clicks, and cannot reopen a dismissed or superseded guide.

The setup adapter is not yet supplied by the shared host. That wiring and a native
notification authorization probe remain required. The setup renderer's hidden
Electron screenshots exercise synthetic states; they prove layout and dispatch,
not permission grants. No original desktop reference is available for style
scoring, so neither changed screen has a fidelity score or claim. Installed real
microphone/system audio, calendar connection, notification delivery and final
summary acceptance still require the notarized bundle and the user's OS grants.

## Persisted meeting settings

The meeting controller now exports `preferences()` and `updatePreferences(input)`.
They require the current authenticated owner; saves serialize, recheck identity
before atomic replacement, and use an owner/origin hash under `stateDir` with
private permissions. Corrupt state is reported and preserved. Detection defaults
to the existing behavior, system audio defaults on, and lead time defaults to60
seconds. Supported lead times are0,60,300,600seconds. The helper receives this
value and compares it to the real event start without rewriting event times.

Disabling detection stops only its own watcher and clears pending prompts. It
does not cancel an active recording. Audio changes apply at the next recording;
the router snapshots its source choice. `isDetecting()` reports watcher state;
`isEnabled()` continues to report whether the controller's account scope exists.
The menu session's `detection.isEnabled` callback must now use `isDetecting()`.

Supply optional `settings` to `createMeetingDesktopHost`: `read` delegates to the
controller's `preferences`, `update(input,isCurrent)` rechecks the guard then
calls `updatePreferences`, and `openCalendars(isCurrent)` opens the authorized
calendar settings route. Mount a Meeting settings menu action calling the host's
`showSettings()`. The local surface displays confirmed persisted values, blocks
repeated saves, and retains errors/retry. It never initiates recording.

The controller passes `{ systemAudio }` to `permissionGranted`. The shared host
must forward that choice into `captureAccess.prepare(current,sources)` and omit
its screen-grant requirement when false; `captureAccess.fix` accepts the same
optional source choice. Both default to requiring system audio for compatibility.
A microphone-only recording still requires microphone access.

`calendarIds:null` means all available calendars, `[]` means none, and an explicit
list filters strictly on a validated event `calendarId`. Missing IDs are excluded
under an explicit selection. Service dependency: the current connected-event feed
omits per-calendar IDs. The calendar reader/action owner must preserve the
provider calendar ID in event rows and supply selectable calendar metadata before
claiming that the native calendar selector is complete. The local calendar
settings link alone does not prove that requirement. No credential is requested.

Source settings and setup surfaces have hidden Electron render receipts for
pending, failure, retry and confirmation with no focus or overflow. They have no
matched desktop reference for style scoring, so there is no fidelity claim.
Real installed capture and permission checks remain separate acceptance work.

Microphone-only journals now persist `systemAudio:false`; older journals without
that field still require both tracks. Recovery preserves the selection, rejects
unexpected system chunks, and retains the existing sequence/upload completeness
checks. The finalize action already accepts zero system chunks. No old two-track
expectation was removed: the original six-chunk case remains, and a new
microphone-only three-chunk case was added.

## Meeting in-page record path (11/3 18:18)

The meeting-notes web template's in-page "Start recording" does not call this
native module. `TranscriptPanel.start(true)` calls `startTranscriptRecorder`,
a browser `MediaRecorder` that requests `getDisplayMedia({audio:true,video:true})`
then `getUserMedia({audio:true})` and posts chunks to
`/_agent-native/transcribe-voice`. So its failure is the embedded page's media
denial, fixed by the app-main-frame media grant in
`apps/desktop/src/preview/BrowserSession.ts` (`media` -> `grantAppMedia`,
`display-capture` -> granted for a live app main frame). macOS system audio rides
`setDisplayMediaRequestHandler({useSystemPicker:true})`; `supportsSystemAudio`
stays Windows-only for the `"loopback"` fallback, which is correct for Electron 44.
The native helper path (tray "New note", notice accept) is separate and captures
mic + system audio itself.

## Desktop settings and setup wiring status (11/3 18:18)

`settings` is supplied to `createMeetingDesktopHost` via `meetingSettingsAdapter`
(guarded read/update + `openCalendars`), and the application menu's "Meeting
settings" item calls `meetingHost.showSettings()`. The `setup` adapter remains
unsupplied: its calendar half is reachable through Meeting settings -> "Choose
calendars" -> `/settings/calendar`, but its notification half needs an OS
authorization probe that Electron 44 does not expose
(`systemPreferences` has only `getMediaAccessStatus`/`askForMediaAccess`/
`isTrustedAccessibilityClient`), so supplying setup would pin the card to
"Notifications: unknown" and never reach the ready state. Needs a native helper
(or a shell-owned probe) before it is honest to wire.

## Request: a non-activating panel option for the floating surfaces (11-10)

The M5 report's item 1 — _"clicking the notification opens the main desktop app window"_ — is not an app-side call:
the notice's primary never reveals the app (`openNote(id, {reveal:false})` -> `openApp` skips `showInactive`,
`DesktopNative.ts:804-826`). What is left is macOS activation: our notice and offer panels are **focusable**
(because a window that cannot become key never receives the click at all — the click-through bug `37d890c60`
fixed), and clicking a focusable panel of an inactive app activates that app, which orders its normal windows
front. A main window that is visible but behind therefore comes forward with no code asking for it.

What would close it, in the window host rather than the meeting surfaces:

- an option on the floating surface windows that gives them `NSWindowStyleMaskNonactivatingPanel` (Electron
  exposes `type: "panel"` but not that style mask), so a press is delivered without activating the app; or
- `setFocusable(false)` plus an AppKit click-forward shim that delivers the press to the panel anyway.

Please expose one of those on the surface factory this lane already calls (`createFloatingWindow` /
`meetingPanelOptions` in `agent-native/native/meetings/surfaces.ts` is where it would be requested). Until then
the pill sits on the call correctly but a press can bring a visible app window forward, which is exactly the
complaint. Recorded here and in `atlas/meeting-notes-desktop/gaps.md`; no blind window change was made in this
branch, and reverting the panel to non-focusable is not an option — that is the click-through bug.
