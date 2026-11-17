# Daily-use gaps

ownerRound: widget-unit-r3. Work from the top. An implemented adapter without installed proof remains partial.

| Rank | Module                                    | State   | Required proof                                                                              | ownerRound     |
| ---- | ----------------------------------------- | ------- | ------------------------------------------------------------------------------------------- | -------------- |
| 1    | Start recording without an open note      | partial | Create a private note, record, finish and recover under the current account                 | widget-unit-r3 |
| 2    | Calendar and call detection               | partial | Provider connection, account changes, denied permissions and real call detection            | widget-unit-r3 |
| 3    | Meeting end                               | partial | Authoritative last-microphone-app exit and eligible system-transcription timing             | widget-unit-r3 |
| 4    | Tray and navigation                       | partial | Installed menu, current/upcoming meetings, new note, settings and teardown                  | widget-unit-r3 |
| 5    | Call and meeting offers                   | partial | Both account assignments, accept/dismiss, cooldown, hover timeout and stale-owner rejection | widget-unit-r3 |
| 6    | Recording widget and transcript           | partial | Installed window transitions, real levels, transcript updates, hover and display changes    | widget-unit-r3 |
| 7    | Hot corner                                | partial | Entry, exit, single creation, account lifetime and default setting                          | desktop-r1     |
| 8    | Quick chat                                | partial | Background input, valid routing, shortcut conflict and disposal                             | desktop-r1     |
| 9    | Permission, presence and privacy surfaces | partial | Actual device state, provider state, failure recovery and installed comparison              | menubar-r4     |
| 10   | Virtual camera configuration              | missing | System extension and platform approval; implementation has not started                      | desktop-r1     |

## Window model

The call offer, dark consent card and recording capsule reuse one inactive native window. The transcript is a separate transient window. Offer-to-capsule resizing retains the top-left position and clamps against full display bounds. First-show placement uses the active display and the state's width. Cursor movement alone does not move the widget to another display. Saved free placement and dragging remain open.

The title-bearing offer is 147 by 184 points; the untitled variant is 123 by 152. Acceptance starts once, waits at least five seconds and requires recording acknowledgement before the 42 by 70 capsule replaces consent. Preflight failures restore controls, pending-finish failures expose Retry, and account or call loss revokes old actions. Slow loading cannot overwrite a newer widget role.

### Clicking a widget card activates the app and can raise an already-visible main window (11-10)

M5 item 1 says _"clicking the notification opens the main desktop app window"_, twice now, and the app-side path does
not do it: the notice's primary runs `acceptRecording` -> `startRecording` -> `newNote` -> `openNote(id,
{reveal:false})`, and `openApp` skips `showInactive()` whenever `reveal === false` (`DesktopNative.ts:804-826`).
Nothing else on that path calls `show`/`showInactive`; `openShell` does, but only the tray/settings entries
reach it.

What is left is macOS activation: the notice is a **focusable** panel (`meetingSurfaceFocusable`, made focusable
by `37d890c60` because a window that cannot become key never receives the click at all), and clicking a panel of
an inactive app activates that app, which orders its normal windows front — so a main window that is visible but
behind comes forward even though no code asked for it. The reference avoids this by using a genuinely
non-activating panel (`NSWindowStyleMaskNonactivatingPanel`); Electron exposes `type: "panel"` but not that mask,
so the fix is a shared-shell seam: a non-activating panel option on the floating surface windows, or a
`setFocusable(false)` panel with an AppKit click-forward shim so the press still lands.

Recorded, not built here: the window host is the integrator's seam, and the alternative (making the panel
non-focusable again) is the click-through bug #271 fixed.

## Visibility and account conditions

No idle floating capsule is shown. Detection may present an offer; recording keeps the capsule visible. Call exit alone neither invents a finish prompt nor establishes that capture should stop. Conditional automatic stop requires authoritative system-transcription timing and the last microphone-app exit signal. The clock transport is integrated; per-platform call-end events are insufficient. Account-assigned decision and browser-extension branches remain separate conditions.

The compact offer requires its account rollout assignment. Without an assignment, the notice fallback remains. The trusted host still needs to bind the account's actual assignment; no identity is hardcoded and no extra settings row is invented. Calendar notices retain their own scheduling. Recording does not automatically open an auxiliary assistant card; that is a separate account-selected feature driven by generated content. Calendar and call offers use the owned custom panel alone; the duplicate system-notification delivery port is removed. Its replacement adapter test dispatches Start twice and verifies one recording action. Call offers share a 120-second cooldown starting after successful current presentation. Compact offers expire after twenty unhovered seconds and retain the remaining budget across hover.

## Recording and transcript

Both capsule rows open the active note. Hover opens the transcript; pointer exit dismisses it. The normal transcript contains speech bubbles, with explicit microphone speech on the right and system speech on the left. It has no invented title header or footer action strip. Near-bottom readers follow appended speech within a 48-pixel threshold; readers scrolling into history keep their position. Recovery retains its actionable failure controls.

The recording producer supplies independently normalized microphone and system levels under recording and owner guards. The widget consumes those levels without opening another audio stream. Unknown mute state remains unknown; explicitly muted or disabled channels contribute no signal. Null clears restore initial dots. Installed delivery and motion still need verification. Interim text, utterance grouping and finer attribution need authoritative transport metadata. No interim status is inferred from missing fields.

## Preserved regression history

Four historical generic-end-prompt contracts from 6571b2f41 remain visibly retired with their assertions intact. Four provisional tests from the unmerged widget candidate that required the superseded header, hint, explicit Collapse or normal panel controls are also visibly retired. Two further provisional tests assumed separate offer and capsule windows. Two superseded system-notification delivery contracts also retain their complete prior fixtures and assertions as visibly retired tests. The earlier automatic capture-banner fixture is also retained as a visibly retired test; recording alone must not manufacture an assistant card. These thirteen retired contracts are not counted as passing tests.

Active replacements cover bubble layout, escaping, empty state, hover/leave, stale-note access, tray Stop, scroll preservation, consent timing, delayed acknowledgement, shared-window recovery and slow role transitions. First-show placement assertions retain their values and use a fresh widget; retained-position behavior has its own regression. Existing notice-rail assertions remain active.

## Installed acceptance and measurement

Source and fixture evidence do not establish installed behavior or visual acceptance. Every native surface needs the running-app reference, an installed same-state and same-size capture, side-by-side comparison, independent image review and the canonical gate. The inventory and receipts remain with the QA owner. No changed screen currently has a numeric style score because the paired installed captures and style snapshots are unavailable.

The main note and provider connection flows still require direct, embedded and installed day walks. Native hardware testing remains with its dedicated QA owner. Signing, notarization and installation remain with the team CI and installation owner.

Research details and historical evidence are preserved in the private lane notes and in repository history, outside this product gap list.

### The notice's "Join <app>" label is a data gap, not a rendering one (11/6 08:15)

Correcting the earlier note in this file that described the join variant as needing "host actions and
join/recap state". Reading the notice renderer's label derivation exactly
(`notification--*.js`, the card's pre-render block):

```js
A = e.isTriggeredFromMicApps,
j = e.vcMetadata,
M = j?.joinURI,
P = j?.conferenceSolutionName === `Google Meet` ? `Meet` : j?.conferenceSolutionName,
te = M ? `Join ${P ?? `Meeting`}` : `Take notes`,
```

so the primary's text is `Join <app>` **only when the notification carries `vcMetadata.joinURI`**, with
`conferenceSolutionName` as the app name and a hard-coded `Google Meet` → `Meet` shortening; otherwise it
is `Take notes`. The primary's `onClick` is the same `sendNotificationAction(id, "click")` either way, so
the label is pure presentation over data.

Our notice payload has no `vcMetadata` at all: detection `platform` + `callTitle` give us the app name for
the body, and the calendar event gives `joinUrl`, but neither is the VCAM metadata pair. Filling the label
from the calendar `joinUrl` would be wrong in a visible way (a calendar join link is not the mic-app's
conference metadata). So this stays unbuilt until the detection helper forwards `vcMetadata`
(`joinURI`, `conferenceSolutionName`) with the event — a data seam, recorded here rather than approximated.

## Notice action is a split button in the original (built 11/10; two rows still open)

Measured 11/6 against the real notice capture (`granola-states/2-call-detected/real-notice-zoom-1104/`):
the original's action row is a **segmented control** — a primary segment (icon + label + second line)
and a disclosure segment with a chevron, separated by a hairline, inside one `rounded-xl` group.
Opening the chevron shows a menu with `Join Meeting` (only when the event has a join link and the
notice was not triggered by a mic app), `Cancel` (only while auto-start is counting), `Open Granola`,
`Turn off notifications for <app>`, and `Change Notification Settings`; the source renders the split
button and its `menuItems` at notification chunk 1154-1265 (group `flex shrink-0 rounded-xl shadow-xs`,
disclosure `h-12 rounded-l-none border-l-0 p-1.5`, menu items at 1208-1265).

Ours used to be a single button with no disclosure and no menu. Built 11/10: the card now renders the
segmented group (primary `rounded-r-none` + disclosure `rounded-l-none` with a chevron), the menu under
the card, and the window grows to `card + menu + 6 + 24` while it is open, keeping its top edge and its
404 pt width — the same shape as the original's `notification-dropdown-open` resize, which changes only
the height (`i.setSize(404, o + 24)`, main index.js 157675-157683).

Rows, and how each is backed now: `Join Meeting` (`options.openJoinUrl`, the same seam the primary uses),
`Open Meeting Notes` (`actions.newNote`, the tray's new-note path), `Turn off notifications for <app>`
(`notificationApplicationId` from the detector event, written to `silencedAppIds` through the settings
queue), `Change Notification Settings` (`actions.openSettings`). Renderer receipt:
`widgets/notice-menu-1110/receipt.json` (31 checks, real Electron, no installed app).

Still open, recorded rather than approximated:

- `Cancel` exists in the original only while auto-start is counting; we have no auto-start countdown.
- `Change Notification Settings` opens settings but not the notifications page: the shell's
  `openShell` takes only a target, so the page hint is the renderer's to add.
- The original reserves a 400 pt content height while its dropdown is open (window 424). Ours reserves
  the menu's own measured height, which keeps the click-blocking window area as small as the rows need.
- The rows are buttons inside GET forms (the only dispatch channel this document has); the original's
  are Radix `role="menuitem"` items, so the accessible role differs.

### Turning an app's notifications back on has no control (11/10)

`Turn off notifications for <app>` now writes `silencedAppIds`, but nothing reads that list back to a
person: `readNotificationPreferences`/`updateNotificationPreferences` have no caller outside
`agent-native/native/meetings`, the meeting settings adapter carries only the legacy `MeetingPreferences`
(`autoDetect`, audio source), and no settings surface lists silenced applications. So a press on that row
is one-way in the app — the app it names stops offering notes and only the preferences file can undo it.
The original's `Change Notification Settings` leads to a page that does list them, which is why its row is
reversible. Closing this needs the settings consumer (shared shell) to expose the field, or a control of
our own on a surface this lane owns; recorded rather than approximated.

## Menu-bar menu: what the original carries that ours does not (measured 11/6 10:20)

Read from the original's tray builder (main `T7`, index.js 162862-163005). In order, its menu is: meeting
rows, separator, `Open Granola` → open app, `New Note` → new document from the tray, `Settings` →
settings on the calendar page, the version row (disabled), update rows (`Check for updates`,
`Downloading v… (%)`, `Install Latest Version (v…)`, `Latest version`), a `Troubleshooting` submenu
(`Record Performance Trace (10s)`), `Quit`, and — when more than one window is open —
`Don't show events in the menu bar`, `Quit Completely`, `Restart Granola`, `Quit Options`.

Ours carries `Open Agent-Native` (the neutral name for `Open Granola`), `New Note`, `Settings`, the
version row, `Voice` (the shared shell's section), `Quit`, `Updates managed by your team`, and three
entries the original does not have: `Stop recording`, `Retry finishing` and
`Some calendars unavailable — Retry`. The tray `Stop recording` came from an orchestrator request
(11/4 05:15) whose premise was "where the original's tray/notice has it"; the original's tray has no
stop entry at all, and stopping lives on the recording pill and the note page. Removing it is a
product call for the menu-bar owner, not a silent edit here, so it is recorded rather than deleted.

Not built, missing on our side: `Don't show events in the menu bar` (needs a persisted preference and a
tray rebuild), the `Troubleshooting` trace submenu, and the multi-window quit options submenu. The
menu bar is shared code that this lane does not own; this is the itemised diff for whoever does.

### What the split button needs, measured from the source (11/6 10:52), so it is implementable in one pass

- the window grows with the menu: `notification-dropdown-open` sets `dropdownOpen` and resizes to
  `max(400, contentHeight) + 24` wide 404; closing restores `contentHeight + 24` (main index.js
  157675-157683, `a8 = 80`, `o8 = 400` at 157112-157113). The renderer also reports
  `notification-content-height` continuously so the window tracks the card (157665-157673).
- menu chrome: content `max-w-sm min-w-[220px] overflow-y-auto rounded-xl p-1 bg-surface-elevated
  shadow-lg ring-[0.5px] ring-hairline`; item `gap-2 rounded-lg px-2 py-1.5 text-sm` with a highlighted
  fill; separator `mx-2 my-1 h-[0.5px] bg-hairline` (Menu chunk 1743-1810).
- disclosure segment: `h-12 rounded-l-none border-l-0 p-1.5` holding the chevron, inside a
  `flex shrink-0 rounded-xl shadow-xs` group with the primary segment `rounded-r-none` (notification chunk
  1154-1210).
- items, in source order, with their conditions and actions: `Join Meeting` (only when the event has a join
  URI and the notice was not triggered by a mic app) -> `join_meeting`; `Cancel` (only while auto-start is
  counting) -> dismiss; `Open Granola` -> `start_note`; separator; `Turn off notifications for <app>`
  (mic-app triggers only) -> `turn_off_notifications_for_app`; `Change Notification Settings` ->
  open settings on the notifications page (notification chunk 1208-1265).
- gaps to close before building: we have no `join_meeting` action (we hold the join URL but never open it),
  no per-app notification mute preference, and the menu needs the resize IPC above. The primary button's
  click path is also unproven (poster dead), so a menu behind it cannot be verified natively yet.

### Level display: what a capture that stops reporting must look like (11/10 15:4x)

The M5 saw two different frozen meters and they are two different defects.

1. **A cleared stream** (`onAudioLevelsCleared` -> `setAudioLevels(null)`) painted the resting offsets and armed no
   watchdog, so the bars never moved again while the recording stayed live. That is what a capture channel going away
   looks like, with no error at all. The reference animates the meter whenever it has no gain to draw (nub
   `nub-mzdBUjNK.js:470-495`), so a cleared stream now starts the same self-animation and logs
   `widget: the level stream cleared; animating the meter on its own`.
2. **An error state** (transcription failed) is a _different_ face in the reference: `transcriptionState` `starting`
   or `error` replaces the capture row with a 12 px spinner at 40 % white (`nub-mzdBUjNK.js:6959-6972`, ring recipe
   `:4116`) next to the `!` badge, and never draws a meter at all. Ours kept drawing `.live-meter` there, which is why
   the report reads "bars stop, three static green dots, yellow `!`".

Both are fixed in the dock (team-dmg `40d0e84e0d` and its follow-up PR #329). What is **not** fixed is why the capture
stops: that needs the M5's own log (`meeting failed: …` from `03c50c30`, `widget: hiding the recording dock`,
`widget: no audio levels arrived`, and now the new cleared-stream line) on a build carrying these commits.

Related helper contract, corrected here: the helper used to emit a level only when _both_ channels had a current
window (`MeetingLevels::paired()`), so a stalled system tap silenced the microphone level for the rest of the call.
Each channel now reports on its own and the other side falls back to its last value/silence, matching the app-side
meter's single gain `max(microphone, system)`.

### A recording no longer ends because a status check went unanswered (11-13)

The 30 s identity poll tolerates three consecutive failures, and the third one paused the recording: `pause()` stopped
the level stream, suspended the recording and stopped the helper, then the failure reached the widget's terminal error
state - the meter clearing first, then the `!` badge (`flow.ts:341-352`, `pause` at `flow.ts:96-104`). The counted
failures included `MeetingIdentityUnavailableError`, which is the "nobody answered" case: a timeout, a 5xx, an
unreadable body, a laptop that slept or roamed Wi-Fi mid-call. That is not the session saying the person went away, and
the capture is local, so the call was ending for a reason unrelated to the meeting.

Now only a definite answer from the session counts toward the pause: a refusal (401/403, which also fails the uploads)
still retries and still pauses after three, a changed owner or a sign-out still revokes at once, and an unanswered check
only logs `identity: check unavailable; keeping the recording` and retries on its next interval. Same shape as the upload
retry rule: no answer is not a dead call, and the widget is told only when something is actually refused.

### A capture stream that stops delivering frames is reported instead of recording silence (11-14)

`SCStream` can stop delivering audio without an error the app can observe — system sleep, a display or audio-device
change, permission churn. The helper kept running with a dead stream: the recording looked alive, wrote silence, and the
dock's meter simply stopped, which is the other face of the report "the bars stop, become three static dots, then a
yellow `!`". Nothing in the helper or the app noticed.

Now the helper watches the frames its own handlers receive (`helper/src/audio.rs`, `spawn_stall_watch`): a live capture
produces frames continuously, silence included, so a gap of 12 s means the stream itself stopped. It logs
`capture stalled: no audio frames for Ns` on stderr and emits one `capture.audio.stalled` notification, re-arming per
threshold. The app takes its existing recovery path (`flow.ts`): the recording is suspended with its journal kept, the
failure is published, and the dock offers Retry — instead of a frozen meter and a silent loss of the rest of the call.
A capture the user stopped underneath us is ignored (the cancelled flag wins), and a second report from the same dead
stream changes nothing.
