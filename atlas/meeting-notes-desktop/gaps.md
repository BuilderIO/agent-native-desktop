# Daily-use gaps

ownerRound: widget-unit-r2. Work from the top. A built adapter without packaged wiring remains partial.

| Rank | Module                                              | State             | Required proof                                                                                                   | ownerRound  |
| ---- | --------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------- | ----------- |
| 1    | Start recording without an open note                | partial           | Create private note via existing action; session-bound capture and finish; revoke during creation                | overlays-r5 |
| 2    | Calendar and call detection to ask-to-record notice | partial           | Authenticated helper subscriptions, calendar changes, native/browser evidence, permission denied, account switch | overlays-r5 |
| 3    | Meeting end                                         | partial           | Require eligible system transcription and an authoritative end decision; calendar time alone is insufficient     | overlays-r5 |
| 4    | Tray, next meeting and New Note                     | partial           | Real packaged tray menu, new-note recording, upcoming navigation, settings and dispose                           | menubar-r4  |
| 5    | Meeting and reminder notifications                  | partial           | Real local notification; accept/dismiss, no stale owner action                                                   | overlays-r5 |
| 6    | Active-listening and right-edge dock                | partial           | Packaged inactive windows, recording/finish actions, display bounds                                              | overlays-r5 |
| 7    | Hot corner New Note                                 | partial           | Corner enter/leave, no repeated create, disabled by default, teardown                                            | desktop-r1  |
| 8    | Quick Chat                                          | partial           | Own chat surface routed to existing shell, shortcut conflict and disposal                                        | desktop-r1  |
| 9    | Permission guides, presence and auxiliary windows   | partial           | Denied/granted/unknown plus real window receipts                                                                 | menubar-r4  |
| 10   | Virtual camera and webcam configuration             | missing; deferred | System-extension approval may require Apple and Steve; no implementation started                                 | desktop-r1  |

## Measurement

No screen has a style-score yet. The initial slice changes contracts and native surface adapters; a scored desktop reference and packaged matching surface are not available in this worktree. No fidelity claim. Every rendered surface requires a packaged-app receipt and style-score (or an explicit failed/unavailable score reason) before visual acceptance.

## Desktop-r1 implementation evidence

Owned modules now provide the detection/notification/new-note capture/end path. The Rust watcher forwards call-end events and preserves calendar deduplication across unchanged refreshes. The host controller reads the existing authenticated calendar action and maps event records separately from note records. The Electron adapter owns a dedicated tray, safe local notice/dock/corner/chat-launcher windows and opt-in corner sampling. These remain partial until the integrator connects the main desktop host.

Scoped checks include complete synthetic microphone+system chunks/finish, denied permissions, delayed note creation/account replacement, stale callbacks, unrelated end events, scheduled end, calendar paging/snapshots, helper disconnect and cleanup. Private packaged fixture receipts contain real inactive window rasters, navigation actions and a tray menu. They do not establish the main product or live capture.

| Changed screen               | Style-score | Reason                                                                                                 |
| ---------------------------- | ----------- | ------------------------------------------------------------------------------------------------------ |
| Meeting ask-to-record notice | unavailable | No matched original desktop capture/DOM reference in the native-window fixture harness                 |
| Meeting end prompt           | unavailable | overlays-r5                                                                                            |
| Reminder notice              | unavailable | No matched original desktop capture/DOM reference in the native-window fixture harness                 |
| Listening right-edge dock    | unavailable | No matched original desktop capture/DOM reference in the native-window fixture harness                 |
| Hot corner                   | unavailable | No matched original desktop capture/DOM reference in the native-window fixture harness                 |
| Quick Chat launcher          | unavailable | Optional input delegates to the shell; root submission wiring and matched reference remain missing     |
| Menu bar tray                | unavailable | Native menu has no paired style-score reference/export; real menu behavior covered by packaged fixture |

Unavailable is not a pass. No visual fidelity or complete-desktop claim. Main-host/live wiring for the local guides, presence and privacy surfaces, plus deeper Quick Chat, helper configuration, provider/demo windows and local speech processing remain open obligations. The virtual-camera system extension remains unstarted.

## Desktop-r2 local fixture evidence

The image-preview adapter accepts only host-supplied PNG bytes, starts a mouse-transparent window, fits it alongside its anchor and invalidates delayed loads on hide or revocation. The first runtime fixture failed the packaged-app check; the corrected fixture passes with an actual decoded local image, hidden unfocused window and disposal. This is fixture evidence; the main host capture source is not wired.

| Changed screen      | Style-score | Reason                                                                                                                                 |
| ------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Local image preview | unavailable | No paired desktop image-preview capture and matched source image for the scorer. The own-image packaged fixture proves rendering only. |

Permission, presence and privacy adapters have local fixture evidence; their real data sources remain unwired. No image or native content-protection flag establishes guaranteed exclusion from operating-system capture.

Settings spotlight now accepts explicit frontmost-window bounds, clips the cutout to the supplied display and hides when settings are absent or inactive. It never opens Settings or requests access. The existing native settings watcher remains the main host connection. Two lifecycle checks and a real packaged fixture cover the local overlay; no native Settings tracking was run.

| Changed screen       | Style-score | Reason                                                                                                                                 |
| -------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Permission spotlight | unavailable | No paired desktop settings/spotlight reference in the isolated fixture. Bounds are synthetic; no live permission interaction occurred. |

The follow-up adds explicit permission states and a single selected-permission settings action; a compact presence rail with expanded permissions/participant cards; pending, failed and successful notes-request feedback; screen/privacy state; accessibility, active-listening and text/status notices. All text and images are local, callbacks belong to the current account and render, and no permission is requested automatically. The Electron adapter now binds its optional auxiliary API to recording state and revoke/quit teardown.

Private packaged receipts cover the rail, expand/collapse, three-second pending request, retry/success, hidden-action refusal and current source image decode. A large-image invalid-URL failure was reproduced and fixed with bounded native resizing; a corrupt image is rejected. The source-only and fixture labels do not establish live presence, screen-share observation or the main product.

| Changed screen                       | Style-score | Reason                                                                                                        |
| ------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------- |
| Permission guide                     | unavailable | No paired desktop guide capture under matched permission state; original account access excluded in this run. |
| Presence rail and participant card   | unavailable | No matched desktop presence reference or authenticated participant source in this isolated fixture.           |
| Presence permission card             | unavailable | No paired desktop accessibility-guide reference under the same permission state.                              |
| Presence pending/retry/requested     | unavailable | Request service and participants are fixtures; matched reference request states are unavailable.              |
| Screen/privacy indicator             | unavailable | Host sharing/protection inputs are fixtures; no matched desktop capture or live screen-share proof.           |
| Accessibility notice                 | unavailable | Native focus rectangle is supplied by the fixture; no permitted live Accessibility/reference capture.         |
| Separate active-listening notice     | unavailable | Recording state is exercised locally; matched desktop listening reference is unavailable.                     |
| Text preview and local status notice | unavailable | Generic host-fed local text only; no matched provider card or desktop reference.                              |

## External integration still required

1. The shared desktop menu, session resolver and first-demand grant flow are installed. The signed build still receives this branch through the orchestrator; live permissions and service checks remain separate.
2. Permission snapshots, native Settings-window watcher/drag helper, focused-window bounds, authenticated participant/request services and observed screen-sharing state must come from their existing host/service owners. No synthetic evidence may be presented as live detection.
3. Provider notification payloads, answer/citation services and remote demo content require their real service/renderer adapters. The generic status/text card is only a local subset. Child-window parenting and quit-confirmation already use shell-owned window/dialog facilities and need the host policy connection.
4. Live microphone/system audio, real call/calendar detection and matched reference scoring remain unverified until host wiring and the isolated permission/account check.
5. The webcam system extension remains unstarted and deferred. No signing operation was performed.

## Latest source and local runtime follow-up

The presence card now uses the inspected dark palette, larger permission typography and pill action, compact participant rail, a reminder chooser and own monogram artwork. Passive windows now use non-activating native panels on macOS, hide from Mission Control, remain on fullscreen workspaces without changing process activation, and use the appropriate floating/notification/guide level. These rendering/native configuration changes are source-observed and exercised in the isolated packaged fixture.

Disk temporarily blocked the bundle below the 15 GiB floor. After space recovered, the current-source packaged fixture passed 20 local states, real panel/workspace/topmost/nonmovable flags, hidden/unfocused presentation, and document plus internal-card bounds. The stronger internal-scroll check first found an 8-pixel permission-card overflow; moving Collapse/Close to compact header controls fixed it without changing the frame size or weakening the check. All failed attempts remain recorded. These are synthetic local runtime receipts, not a matched desktop reference or live-data acceptance. The presence permission/participant/rail screens, listening/status/privacy windows, local image preview and spotlight remain unscored for the reference reasons above.

## Menu bar follow-up

The unified tray owner accepts authenticated meeting snapshots and separate feature feeds. It derives the current/next title, minute-boundary updates, local-day groups, the imminent meeting handoff and highlighted conference action. Provider artwork comes from Tabler Icons. The connected reader uses the same action and provider-state contract as the home panel; incomplete, disconnected, unavailable and signed-out states remain visible. Default detection is independent of opening the panel or toggling a menu. Capture access is separate from passive detection. Calendar-linked capture verifies note access through the app action without consulting an open pane; New Note capture retries retain a successfully created note.

The shared desktop now mounts the unified owner, routes both feature adapters into it, and keeps Voice in its submenu. Background app sessions use saved trusted scopes or the local backend’s durable environment identity, never the virtual backend slot. Native panels register as auxiliary windows so automatic detection cannot suppress shell creation. First-demand capture grants and the denial guide share account/session ownership. Live capture, call and matched-reference acceptance remain partial. The private-stage updater is unavailable and says team-managed rather than contacting an update feed. Personal-event preferences, provider metadata tie-break inputs and native provider-app opening need host/service support where the current action does not expose them.

| Changed screen                         | Style-score | Reason                                                                                                                                                                               |
| -------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Menu bar title and native meeting menu | unavailable | Native system-menu widgets have no matched renderer reference/export for the scorer; original desktop/account was not launched. Fixture readback does not establish visual fidelity. |

The title is enabled per the requested behavior; inspected source normally gates it behind a preference/remote flag. No title-default or complete-desktop claim is inferred from that difference.

## Shared host menu round

ownerRound: menubar-r4 for recording without a note, calendar/call routing, tray ownership and the filtered permission guide. The normal packaged desktop boot now runs the mounted host with a single owner and non-owning Calendar/Meeting feeds. Local fixture receipts cover seventeen menu/session states, real note opening and calendar settings navigation, denied-grant retry without a duplicate note, direct-note recording and highlighted conference recording, both synthetic audio tracks, detector notice first-use permission demand, scope replacement and cold restart. These are current host receipts, not native-module-only fixtures.

The cold-start check exposed a virtual-backend-slot mismatch and a native-panel fallback window bug. The default scope now uses the local backend’s persisted environment identity; a saved trusted app scope takes precedence, and a missing or malformed identity remains unavailable. Native panels cannot satisfy shell window creation. Controller authorization pins the identity before any flow note read/write.

The native menu/title and filtered permission guide still have no style-score: no matched system-menu export or desktop guide reference under the same permissions is available to the scorer. Screenshots are limited to the menu bar strip. No visual fidelity claim. Real microphone/system audio, actual call detection, conference application selection and the live updater remain unverified. No camera helper or system extension was started.

## Overlay follow-up

ownerRound: overlays-r5 for start-from-no-note, calendar/call prompt, meeting end,
active-listening rail and live transcript. Existing menu-bar work is retained.
The recording rail now expands a current-note transcript from the existing
get-meeting-note/list-transcript-segments actions, with loading, empty,
unavailable/retry and finish states. Account revocation and stop abort pending
reads. Cached transcript offsets recover after segment removal. Unchanged
responses do not reload the widget. Open note targets the recording's note.

The isolated ad-hoc packaged fixture exercises actual native panel windows,
call/calendar prompt actions, expansion, transcript reads, unavailable/retry,
collapse, unrelated end refusal, Keep recording, finish retry and teardown.
Account, detector, capture state and transcript are explicitly synthetic; no live
media or real service acceptance is implied. The normal host consumes this path
through its existing desktop adapter; no shared shell change is required.

| Changed screen                      | Style-score | Reason                                                                                         |
| ----------------------------------- | ----------- | ---------------------------------------------------------------------------------------------- |
| Call/calendar start prompt          | unavailable | No matched original desktop capture/export; desktop-control tools unavailable in this session. |
| Live recording rail                 | unavailable | Source-observed dark compact rail only; no matched native-window reference.                    |
| Expanded live transcript            | unavailable | Packaged rendering measured locally; original account/window capture unavailable.              |
| Meeting-end and finish-retry prompt | unavailable | No matched original end/retry state under the same permissions.                                |

No fidelity claim. Live microphone, system audio, real call detection and original
window comparison remain unverified. The initial nine helper-dependent skips were recovered by installing the current
Rust toolchain and building the unchanged fake-capture helper. The final 86 checks
pass with zero skips. The packaged fixture uploads six synthetic microphone/system
chunks, retries finalization once and confirms helper/window teardown. No helper
implementation or expectation was weakened.
The camera system extension remains unstarted.

## t3-meetings source evidence 11/3 18:37 (ownerRound overlays-r5)

Recent source slices, all in team-dmg (PR10 `1f3cfe492`, PR36 `f96406e48`, PR38 `d5893faa5`):

- **No OS calendar framework**: `helper/src/eventkit.rs`, the `NSCalendars*` Info.plist keys and the build flag are removed; upcoming meetings, the menu countdown and detection read the authenticated workspace `list-meeting-calendar-events` connection. Tests: "meeting capture ships no local calendar framework or permission declaration", "connected calendars never expose or request an OS calendar permission".
- **Permission prompt, never silent**: a not-determined microphone asks macOS once (`askForMediaAccess`), an unknown system-audio state goes through the screen-capture request, a denial shows the guide. Tests in `MeetingCaptureAccess.test.ts` and `BrowserSession.test.ts`.
- **Meeting access renders**: `MeetingDesktopHost.showPermissions()` calls `auxiliary.showPermissions(statuses, undefined, setup, "status")`, which bypasses the repair-only hide branch. The menu-session background session resolves at startup (`resolveMissingBackground`), so the panel opens without a note being open.
- **Meeting settings mount**: `settings` is supplied via `meetingSettingsAdapter` (guarded read/update + `openCalendars`); the application-menu "Meeting settings" item calls `meetingHost.showSettings()`; a helper-down case falls back to opening the settings view. Tests in `desktop.test.ts` and `MeetingDesktopHost.test.ts`.
- **Audio-source preference**: `captureAccess.prepare`/`fix` now receive the controller's `{ systemAudio }`, resolved at demand time through `prepareCaptureWith`; "Microphone only" no longer requires Screen Recording.
- **In-page record root cause**: the web Transcript panel's "Start recording" is a browser `MediaRecorder` (`getUserMedia` + `getDisplayMedia`), not this native helper; it is fixed by the app-main-frame media grant in `BrowserSession.ts` (`appOriginForProfile` for meeting-notes is `LABS_ORIGIN` on the shared `labs-session` partition).

Still open, none owned by a source change here: (1) the optional `setup` adapter's notification half needs an OS authorization probe Electron 44 does not expose; (2) matched real running-app originals for the notice/nub/menu (and desktop onboarding/settings) — desktop-meetings 0/41; (3) installed hardware proof of all six rows (native-qa). No screen has a style-score and none is claimed.

## Source constants for the desktop surfaces (11/3 20:05, source-first)

Read from the original's de-minified main process
`<source>/dist-electron/main/index.js`. These are the exact
values the surfaces must use; kept here with line numbers, never in commits.

Nub / right-edge dock and panel (`ZD`, main:56170-56180):

- `pill: { width: 36, height: 66 }`, `panel: { width: 326, height: 480, minHeight: 221 }`
- `edgeGap: 4`, `verticalGap: 8`, `meetingRow: 30`
- hover canvas `width: 476, height: 664, anchorY: 332`; draft `420 x maxHeight 520, chipHeight 40, chipGap 6`
- default anchor Y = primary workArea.y + round(height * 0.42) + pill.height/2 (main:57213, `DRe=0.42` main:57028)
- Our surfaces.ts uses `dock [36,66]`, expanded `[326,480]`, and a 4px edge gap — matches.

Meeting-start notification window (main:157471-157474):

- window `404 x 104`; x = `workArea.x + workArea.width - 408` (main:157388-157391 `Opt`); y = `workArea.y + 4` for the first card (`kpt` main:157392 with `$ft=16` main:157114, `tpt=12` main:157116, `npt=12` main:157117)
- default content height `a8 = 80` (main:157112), so 80 + 24 = 104; our notice uses `ceil(cardHeight)+24` and x = right-408, y = top+4 — matches.

Active-listening notice (main:53389-53401 `bT`, `lT=400` main:53375, `uT=0` main:53377) is a separate 400-wide surface; not the meeting-start notice.

Remaining fidelity is inside these correctly-sized windows (iconography, colour, internal layout, states), which the real-app gate must confirm; no screen is claimed.

### Nub position: source uses a 70% anchor, ours is centred (candidate divergence)

Original collapsed-nub position, main:56566-56573 (`vO`):
`x = display.bounds.x + display.size.width - Tk().width` and
`y = display.bounds.y + Math.round((display.size.height - 37) * 0.7)` (`YLe=37`, `XLe=0.7`).
For a 1440x900 display that is y ~= 604 (pill top), i.e. about 67% down the screen, anchored
to the full display bounds. `Tk()` main:57185 returns the collapsed window as `{width: 42,
height: IRe()}` (main:57180 `IRe` = 130 on darwin, or 70, +30 when `ak()`), so the window is
42 wide, slightly wider than the 36px pill it centres.
Our surfaces.ts puts the dock at `y = workArea.y + round((workArea.height - height)/2)` — the
vertical middle, ~417 at 900 tall — and at `x = workArea.right - 36 - 4`. So the x is within
2px of the source but the y is a real divergence (~187px higher).
Why it is not changed this turn: the source anchors to the full display bounds, and our
surface options expose only `workArea()` (menu bar excluded), so an exact port needs a
display-bounds accessor; and the hard gate requires the real running-app original to confirm
a position before any screen is called done. Recorded as the top position item for the round
that has the capture. File:line above; not inferred from a screenshot.

### Notification copy/actions from the source (11/3 20:10)

The notification renderer is `dist-app/assets/notification--YlSz5cz.js` (the surface the
404x104 window loads). Its literal UI copy, extracted from the chunk:
`Take notes`, `Allow and start notes`, `Join Meeting`, `Dismiss notification`,
`More notification actions`, `Turn off notifications for ` + app name, `Change Notification
Settings`, `Open Accessibility settings`, `Open <app>`, `Previous meeting`, `Last time`,
`Room available`, `Continue without <app>`, `Google Meet`, `Auto-starting...`.
Ours (`surface-components.ts` notice) has the title, a phase line and `Take notes` /
`Open note` / `Finish`, with a dismiss X — so `Take notes` matches, but the source's
`Join Meeting` action and the `More notification actions` overflow are missing, and the
dismiss is a bare X rather than `Dismiss notification`.
Not changed this turn: the notice's action set is state-dependent (calendar vs detected
call) and the overflow needs a source read of the notification's action model, plus the
real-app capture to accept any of it. Recorded with the chunk name for the round that has
the capture.

### Tray menu structure and meeting rows from the source (11/3 20:26)

Tray menu template `T7` (main:162860-162915) when signed in:
upcoming-meeting groups (`vyt` main:162527) + separator, then `Open <app>`, `New Note`,
`Settings` (opens settings/calendar), then a disabled version row `<app> v<version>`, then
update rows and Quit options. Group labels are `Today`/`Tomorrow` (main:162534); each event row
is `_yt` (main:162492): `label = myt(event)` (title), `sublabel = gyt(event, …)`
(main:162474) = `start - end`, plus ` · location` when shown, truncated; the highlighted
(current/next) row gets a join icon and opens the join URI then starts a note.
Ours (`menubar.ts` row) matches the row shape (title label; `HH:MM AM - HH:MM AM` sublabel
with ` · location`; highlight row joins + starts). One difference: ours adds an extra heading
group for the highlighted event (`Now` / `Starts X` / `Ends in X`) before the `Today` /
`Tomorrow` groups, where the source keeps only `Today`/`Tomorrow`. Recorded as a candidate
structure difference; not changed (needs the running-app capture to accept a menu).

### Correction: the tray heading group and truncations DO match the source (11/3 20:45)

The earlier "candidate difference" note was my mistake because I stopped at `vyt` and had not
read `uyt`. `uyt` (main:162396) builds exactly three groups: the highlighted event under
`dyt(event, now)` (main:162434) — `Ends in X` / `Now` / `Starts X` — then `Today`, then
`Tomorrow`; the highlighted event is removed from the Today/Tomorrow lists. That is what our
`menubar.ts` does. The truncations also match: title `myt` (main:162466) threshold `$vt=60`
(main:162283) sliced to 57 + `...` — ours `truncate(title, 60)`; sublabel `gyt` (main:162474)
`maxChars` = `eyt=42` with an icon or `v7=50` without (main:162284-162285) — ours `provider ? 42 : 50`.
So the tray menu is aligned to the source; no change needed. The icon/join condition also matches:
the source's `c = ongoing || start - now <= 6e5` (main:162552-162559, 6e5 = 10 minutes) and ours is
`highlighted && Date.parse(start) - now <= 10 * minute` (menubar.ts) — both 10 minutes, used for
the provider icon and the join URI. (An earlier note here said 5 vs 10 minutes; that was wrong.)

### Notification title/body from the source (11/3 21:14)

For a detected mic-app call the source builds `title = "Meeting detected"` (or `"Call detected"`
for FaceTime/WhatsApp, `"Huddle detected"` for Slack) and `body = "Take notes with <app>"`
(main:157780-157795). For a calendar event the notification payload carries the event `title`
and `body` plus `calendarColor` (main:157515-157530) and the card renders title + body with the
colour rail; `"Starting soon"`/`"Now"`/`"Transcribing"` (primary:310490 `snr`) are the calendar
list prefixes, not the notification body. Ours shows the meeting title as the title and the
phase ("Meeting detected" / "Starting soon" / "Meeting ended") as the body, so the detected-call
case matches on `Meeting detected` but the calendar case should carry the event body rather than
the phase. The event body and calendar colour are not on our `MenuBarEvent`/notice feed yet, so
this needs a feed addition before the card can match. Recorded, not changed.

### Tray menu has no stop entry in the source either (11/3 21:17)

Read `T7` fully (main:162860-162985): the tray menu is upcoming-meeting groups + `Open
<app>` / `New Note` / `Settings`, then the disabled version row, update rows
(`Checking for updates…` / `Check for updates` / `Install Latest Version (v<x>)`), a
separator, and `Quit` (with a `Quit Options` submenu containing `Don't show events in the
menu bar` and `Quit Completely`). There is **no Stop/Finish entry while recording** — the
tray icon/title is the next-meeting countdown (`C7` main:162690, `kyt`), not a recording
control. So native-qa's "the menu bar has no stop item" is not a divergence from the app's
own menu; our tray matches. The recording stop lives on the on-screen rail/panel (ours: the
pill's stop control and the expanded panel `Finish`), which is what the checklist row 3 names.
No change needed.

### Nub collapsed pill structure from the source (11/3 21:20)

Read the nub renderer's collapsed branch (`nub-mzdBUjNK.js` ~628-655): the collapsed pill is a
single ghost Button, `aria-label = "Open <app>"`, className `grid h-auto w-full
justify-items-center gap-0 rounded-none p-0 text-current`, whose children are one icon (`size 16`),
one status label span, and — when capturing — one capture-indicator span. So the source's
collapsed nub is **one** button (icon + status + capture dot), and it does not carry a stop
control; the on-screen controls live in the expanded panel (the meeting ask-to-record mini-card
there shows `Take notes`/`Start` + `Not now`, and the dictation variant `Recording dictation` /
`Finish dictation`). Ours collapses to a two-control pill (transcript toggle + stop).
Restructuring our pill to a single button would move the stop into the panel only, which is a
flow change against checklist row 3 ("live transcript, Open note, Finish, Collapse"), so it is
recorded rather than changed blind. Our pill and expanded panel geometry (36x66 / 326x480) match
the source's `ZD` constants.

### Remaining pill/dock items read but not changed (11/3 23:15)

- **Pill internals.** The source collapsed pill is one ghost button (`aria-label "Open <app>"`)
  whose children are spans on `cn = grid h-7.5 w-8 place-items-center` (30x32), inside a `p-0`
  box (`Yt`, nub renderer 533-556); it shows an icon, a status label and a capture dot. Ours is
  two 26px control links inside a `padding:4px` box. Restructuring to the source's single button
  moves the stop into the panel only (flow change vs checklist row 3), so it is recorded.
- **Dock window size (fixed 11/4).** The source's collapsed window is `Tk()` =
  `{ width: 42, height: IRe() }` (main:57185), and the 36x66 pill is centred in it; our window was
  exactly 36x66, so the pill's 0.75px ring and `0 2px 4px -1px` shadow were clipped at the window
  edge. The window is now 42x70 with the pill centred, and it watches the pill's own hit region to
  call `setIgnoreMouseEvents` (main:56560-56565), so the transparent padding passes clicks
  through. The pointer watch is now per surface, since the notice and the dock can both be visible.
- **Expanded panel.** The source nub's expanded chrome is its assistant panel (`Zt`/`Qt`, bg
  `oats-green-200` dark `rgba(38,38,38,.95)`, `p-1`, outline and two-part shadow), which is a
  different surface from our transcript rail; not mirrored.

### Pill state table and quick chat / hot corner (11/3 23:35–11/4 00:38)

The source nub renderer has five pill variants (`$t = [Yt, Zt, Yt, k(Yt, Xt), Qt]`, nub
`nub-mzdBUjNK.js` 532-540) for the five states `jt = { IDLE:0, PROMPT_MEETING:1, ACTIVE:2,
VCAM_WARNING:3, PROMPT_CONSENT:4 }` (270-276), with per-state corner radii
`nn = [17, 16, 17, 24, 16]` (541). So the recording (ACTIVE) pill radius is 17px, not our 18px:

- `Yt` collapsed: `w-8.5 border p-0 shadow-[0_2px_4px_-1px_rgba(0,0,0,0.7)] ring-[0.75px]
  ring-black/80` over `Jt = border-oats-neutral-600/95 bg-[rgba(38,38,38,0.95)] text-white`.
- `Xt` VCAM_WARNING (index 3, radius 24): `border-white/20 bg-oats-yellow-300
  shadow-[0_1px_3px_0_rgba(0,0,0,0.35),0_0_3px_0_rgba(0,0,0,0.55),0_0_0_1px_rgba(0,0,0,0.70)]
  ring-0` (yellow, not our dark).
- `Qt` expanded: `k(Zt, Jt)` where `Zt = border-1 border-hairline bg-oats-green-200 p-1
  text-ink-primary outline-[0.5px] outline-black/20 shadow-[0_10px_15px_-3px_rgba(0,0,0,0.1),
  0_4px_6px_-2px_rgba(0,0,0,0.05)]`.
- Level bars: `Kt` = `h-[16px] w-[2px] rounded-full bg-(--bar-color)` (537-540); the transcribing
  colour is `rn = var(--color-system-dancing-bars)` (#74bd00), the VCAM-warning colour is
  `an = var(--color-oats-white)` (544-546). Our dot now uses #74bd00.

The source collapsed pill itself is a single `O variant:"ghost" aria-label:"Open <app>"` button
(nub 650-690) whose children are three spans on `cn = grid h-7.5 w-8 place-items-center`
(30x32). Our pill keeps the two-control pill (open + stop) because the single-button form
removes the quick-stop path and a tested expectation; recorded, not changed blind.

Landed for source fidelity and no longer gaps: the quick chat (dark 56px pill, centred x, low
anchor `workArea.bottom - round(height*0.05) - 80`) and the hot corner (bottom-left 260x260
window, 220x220 surface panel with a 64px mark over a `bg-fill-primary` pill).

### Calendar notice body and rail colour update (11/4 01:30)

The 21:14 note above is now stale in two ways. (1) The calendar notice body is no longer the
phase: it is the locale time range `timeOnly(start) - timeOnly(end)` (PR #79, notification chunk
main:157803/162782; `timeOnly` = `toLocaleTimeString(locale,{hour:"numeric",minute:"2-digit"})`,
main:3491-3549). (2) The rail colour is the event calendar's `backgroundColor`, falling back to
`#9fe1e7` when the calendar is unknown — `X$(e)` = `(lb().calendars ?? []).find(t =>
t.id === e.calendarId)?.backgroundColor ?? "#9fe1e7"` (main:121237-121242). Our feed does not
carry the calendar `backgroundColor`, so the rail now uses the source fallback `#9fe1e7`
(`--event`) instead of the brand accent; the real per-calendar colour still needs a feed addition.

### Recording level meter (11/4 02:25) — recorded, not changed blind

The source collapsed pill's level indicator is a live meter, not a dot: `Wt`
(nub `nub-mzdBUjNK.js:450-493`) is a `grid` of two `Gt` rows (normal + `-scale-y-100`
mirrored), and `Gt` (494-517) is `flex h-[10px] w-[12px] justify-between gap-[3px]
overflow-hidden` holding three `Kt` bars (520-531) of `h-[16px] w-[2px] rounded-full
bg-(--bar-color)` moved by `transform: translateY(...)`. It is driven by the live
microphone gain (`gain` prop) and the transcribing colour `rn =
var(--color-system-dancing-bars)` (#74bd00), with a `Vt` stale/overlay colour. Ours is a
static 6px dot. Replacing it needs the live gain in the surface view (a data seam) and a
per-frame meter, so it is recorded rather than approximated with a frozen or fake
animation; the dot already uses the correct #74bd00.

### Active-listening notice is a richer 400x400 surface (11/4 02:35) — recorded

The source's active-listening notice window is 400x400 (main:53374-53389 `lT=400`,
`zFe=400`, `uT=0`; `bT()` anchors it top-right `x = workArea.right - 400`,
`y = workArea.y`; `focusable:false`, `panel`, transparent, `showInactive`, and it toggles
`setIgnoreMouseEvents(true,{forward:true})` from the renderer — main:53409-53467,
53519-53528). The card (chunk `active-listening-notification-CNUy0BHq.js`) is
`overflow-hidden rounded-2xl select-none` with `relative px-5 py-2`; the header row is a
32px `size-8 rounded-xl bg-fill-soft-opaque text-ink-secondary` icon tile + a
`truncate text-base text-ink-primary` title + `text-sm text-ink-secondary` subtitle, and
it has many states: a crew/calendar card with "Open Calendar" (chunk 393-404), a
"Searching..." state (443-444), an answer card (`text-base whitespace-pre-wrap` 552), and
Good/Bad answer feedback (498-516). Ours (`auxiliary.ts` `showListening`, dims
`listening: {400,160}`) is a single title + "Meeting audio is being captured." card with
`clickThrough: true`. Replicating the surface means porting its state machine (card kinds,
loading-expiry `VFe=1e4`, dismiss/accept `yT`), not a chrome tweak, so it is recorded.

### Notice has a permission-gated action variant we do not render (11/4 03:40) — recorded

The notice renderer (chunk `notification--YlSz5cz.js`) selects its primary label from the
permission state, not from a flow verb:
`he = y ? "Open Accessibility settings" : micApp ? "Allow and start notes" : "Allow and join ${S}"`
(chunk ~`let he = y`) and its secondary from the same split:
`ue = micApp ? "Continue without <app>" : "Join ${S} without <app>"`. The action bar is
`relative z-10 flex items-center justify-between gap-2 border-t border-hairline p-3`, secondary
left, primary right (variant `sm`), and the granted/open path is the two-line
`Open <app>` + `& open <app>` button we already match. Other labels in the same chunk:
`Join Meeting`, `Previous meeting`, `Room available`, `Last time`, `${Math.abs(r)}m ago`,
`${n} days ago`, `Turn off notifications for `, `Change Notification Settings`,
`More notification actions`, `Set up`, `Required by <workspace> · <n> seconds`,
`Grant permissions to use <app> for <app>`, `Continue without <app>`.

Ours (`surface-components.ts` `MeetingNotice`) labels the primary from the flow verb
(`start` → "Take notes", `notes` → "Open note", else "Finish") and always offers it, so a
detected call with the microphone not yet granted shows "Take notes" and cannot prompt.
Changing this touches the capture/permission seam that belongs to sol-t3-capture (orchestrator
20:50), so it is recorded here and posted as a NOTE for that lane, not patched in this branch.
The granted-case labels we already match ("Open note" + "& open note" = the brand-neutral
form of the source's `Open <app>` / `& open <app>`; "Dismiss notification").

### Notice variant map and the overflow menu we do not render (11/4 04:05) — recorded

Correction + detail after reading the notice root (`He`, chunk `notification--YlSz5cz.js`
2737-2917). The root picks the card by notification field:
`variant === "<early-access>"` → one card, `variant === "watermark-setup-required"` →
another, else `accessibilityRequiredByWorkspace === undefined ? (flag ? Be : Ce) : pe` wrapped
in a client provider. So the **normal meeting notice is `Ce`** (the rail + copy + action segment
we already match), `pe` is the **workspace-accessibility-required** variant (its
"Open Accessibility settings" / "Allow and start notes" / "Allow and join <app>" primary and
"Continue without <app>" / "Join <app> without <app>" secondary), and the earlier note in this
file about that permission label set applies to `pe`, not to the general notice.

`Ce` details, all read:

- Copy column `flex grow flex-col justify-center truncate pr-2 leading-snug select-none`, title
  `truncate text-sm font-book text-ink-primary`, body `text-sm text-ink-secondary-strong` — ours
  matches.
- Action segment `flex shrink-0 rounded-xl shadow-xs` = left button `rounded-r-none` (app icon
  `size-6 rounded-md`, or a VCAM icon when `vcMetadata` is present) whose label is
  `te = vcMetadata?.joinURI ? "Join " + (appName ?? "Meeting") : "Take notes"` and whose
  second line is `Auto-starting...` when `autoStart`, else `& open <app>` when a note exists and
  the notice is not mic-app triggered. **Ours matches "Take notes" and "& open note" (the
  brand-neutral form); "Join <app>" and "Auto-starting..." need the join URI / autostart state**,
  which our notice feed does not carry.
- Right chevron button `h-12 rounded-l-none border-l-0 p-1.5` opens a dropdown with:
  `Join Meeting` (`join_meeting`), separator + `Cancel` (when autoStart), `Open <app>`
  (`start_note`), separator, `Turn off notifications for <app>` (when mic-app + known app id),
  `Change Notification Settings` (`openSettings("notifications")`). The root also has a
  `Last time · <date>` recap panel (`px-2 pb-2`, `rounded-xl px-2.5 py-2`, `mb-1 text-[11px]`).

Ours renders a single primary + dismiss and no overflow. Adding the chevron/dropdown needs the
host actions above (`join_meeting`, `start_note`, `turn_off_notifications_for_app`,
`openSettings("notifications")`), the join/recap state on the notice feed, and a window that
resizes or grows so the menu is not clipped by the 404x104 notice — so it is recorded, not
changed here.

### Nub panel vocabulary and the reminder-agent surface (11/4 06:40) — recorded

Read the nub renderer's string table (`nub-*.js`) and the reminder notification
(`reminder-agent-notification-*.js`).

Nub panel (the dark transcript/assistant surface we deliberately did not build): its
empty transcript hint is `Transcript will appear here` (no results: `No transcript
results`), and the wider vocabulary includes `Listening for speech…`, `Captions are
starting…`, `Captions are reconnecting…`, `Captions are paused`, `Live captions`,
`Search transcript` / `Close transcript search`, `Expand live transcript` /
`Collapse live transcript` (ours already match the last pair), the panel's ask-to-record
mini-card `Take notes` / `Start` / `Not now`, the consent banners (`Always get consent
when transcribing others`, `Always get consent to snapshot shared screens`, `Turn off for
this meeting`), and the assistant (`Open assistant` / `Close assistant`, `Tell assistant
what to do`, `Message assistant`). We changed only the transport empty hint to the
source's `Transcript will appear here`; the rest belong to the panel restructure that
remains a recorded flow change.

The reminder notification is a separate **reminder-agent** surface: a 450px
`bg-surface` dialog with reminder chips (`Be there in 5 min`, `Be there in 15 min`,
`Can we reschedule?`), a chat hand-off (`Open chat`, `Ready in chat`, `Open focus-time
chat. <title>`), an email compose (`Review emails`, `Send email`, `Your sent email`),
`Open <date> in Google Calendar`, `<n> since meeting start`, and `Dismiss notification`.
Ours (`surfaces.ts` `showReminder`) is a plain notice with Open Notes / Dismiss. Building
the reminder-agent surface is a new component tree plus AI action plumbing; recorded, not
attempted.

### In-app recording controls and the idle check-in (11/4 07:12) — recorded

Read the main renderer (`primary-*.js`) and the nub renderer for the recording controls.
The web app's own transcript toolbar carries `aria-label: Finish` (an `xs` icon button),
`Stop transcript` (tooltip) / `Stop transcription` (aria-label), `Resume` / `Start now`
(a join-style trailing action), and the meeting header has `Adjust meeting end time` with
`End time` / `End`. Those are the renderer's controls (the `meeting-notes-2` lane); our
native dock/tray use `Finish`, `End` (collapsed) and `Stop recording`, which stay the
closest native equivalents, so no change here.

The nub renderer also mounts an idle check-in panel whose window `title` is
`Are you still there?` (`type: panel`, `showInactive`, `focusable: true`, dynamic body).
Our lane has no recording-idle check-in; adding it needs an idle timer plus a response
path, so it is recorded rather than guessed.

## Widget unit, source-derived candidate

The transcript belongs in a separate 300 by 350 dark native panel beside the persistent recording pill. It is not the larger assistant conversation panel. The current correction preserves pill geometry, follows hover across the two windows, closes on pointer leave, expires recording offers and withdraws call-end notices when recording finishes. Native visual confirmation and numeric style measurement remain pending.

Remaining unit gaps: the detected-call mini-card and its settling animation; transcript search and captions; source-defined conditional meeting-end handling instead of a generic calendar-end confirmation; dynamic audio-level presentation; saved window bounds and display movement. Inactivity warning timers have no established fixed defaults and must not be guessed. Source test passes do not close these gaps or establish installed behavior.

Both normal recording-pill rows open the current note directly; hover opens the separate transcript panel and its Collapse control dismisses it. Recovery retains explicit transcript controls. The click regression dispatches both row links; expansion, content, geometry and stale-action assertions exercise the pointer path. This has source regression coverage and still needs the installed comparison.

The generic call-ended and scheduled-end confirmation was a divergence. Call/calendar exit alone now withdraws an outstanding offer without inventing a finish prompt or stopping capture. Manual Stop and retry remain available. Conditional automatic stop still requires authoritative system-transcription timing and end-decision inputs; without these inputs recording remains user-controlled. Four historical tests from 6571b2f41 requiring the old prompt are visibly retired with assertions preserved; four new lifecycle regressions replace that obsolete behavior.

### Compact call offer candidate

The account-selected compact call offer uses a separate small native panel, a lime card, a nearby event title or the untitled Start variant, and a twenty-second budget paused while hovered. Acceptance starts the recording action once and shows the dark consent state for at least five seconds and until recording acknowledgement. Permission/preflight failures restore controls, account or call loss revokes them, and pending-finish recovery exposes Retry. Hit testing uses stable layout dimensions rather than entrance-transform bounds. The matched event title also names the newly created note.

Both account variants remain represented: absent rollout assignment retains the notice fallback; an explicit compact assignment selects the small panel. The trusted host still needs the real account assignment binding. Do not globally change fresh-account defaults to reproduce one account's rollout. Native installed comparison, numeric style scoring, actual audio levels, exact motion, notification cooldown and the remaining widget states are still pending. Source-derived tests do not establish visual acceptance.

### Real-reference transcript continuation

Normal transcript hover is a scrollable bubble viewport without a title header or footer action strip. System speech aligns left, explicit microphone speech right, using source metadata; unknown source remains unassigned. The active empty instruction and own neutral product sample replace the assistant-panel hint. New speech follows the bottom while a reader within 48 pixels of the end; scrolling farther up preserves the reading position. Interim status and finer utterance grouping need authoritative transport fields and are not invented. Recovery retains its actionable error controls.

Four provisional tests from this unmerged widget candidate that required the old header, hint, explicit Collapse or normal panel controls are visibly retired with their assertions intact. New bubble, escaping, empty-state, hover, stale-note, tray Stop and scroll-follow regressions establish the replacement contract. They are not counted as passing tests. Existing source-default notice-rail assertions remain active and unchanged. Detected-call cooldown now defaults to 120 seconds across call sources and begins only after successful current presentation; calendar scheduling remains separate.

### Shared widget window model

The detected-call offer, dark consent card and recording capsule reuse one inactive native window. Resizing retains its top-left position and clamps against the full display; it does not re-anchor the capsule at the right edge after a wider offer. The transcript remains a separate transient window. Logical roles have independent revocation and dynamic navigation dispatch so old offer controls cannot start another recording after the same window becomes the capsule. Slow offer loading cannot replace a newer recording state.

Two provisional unmerged candidate tests that assumed separate offer and capsule windows are explicitly retired with assertions retained; new shared-window consent, late acknowledgement, stale-load and recovery cases cover the actual model. First-show placement assertions keep their values and now explicitly use a fresh widget; retained-position behavior has its own regression. Installed native comparison remains pending.
