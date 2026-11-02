# Daily-use gaps

ownerRound: desktop-r1. Work from the top. A built adapter without packaged wiring remains partial.

| Rank | Module                                              | State             | Required proof                                                                                                   | ownerRound |
| ---- | --------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------- | ---------- |
| 1    | Start recording without an open note                | partial           | Create private note via existing action; session-bound capture and finish; revoke during creation                | desktop-r1 |
| 2    | Calendar and call detection to ask-to-record notice | partial           | Authenticated helper subscriptions, calendar changes, native/browser evidence, permission denied, account switch | desktop-r1 |
| 3    | Meeting end                                         | partial           | Match active call, prompt to finish; ignore stale/unrelated end, finalize once                                   | desktop-r1 |
| 4    | Tray, next meeting and New Note                     | partial           | Real packaged tray menu, new-note recording, upcoming navigation, settings and dispose                           | desktop-r1 |
| 5    | Meeting and reminder notifications                  | missing           | Real local notification; accept/dismiss, no stale owner action                                                   | desktop-r1 |
| 6    | Active-listening and right-edge dock                | missing           | Packaged inactive windows, recording/finish actions, display bounds                                              | desktop-r1 |
| 7    | Hot corner New Note                                 | missing           | Corner enter/leave, no repeated create, disabled by default, teardown                                            | desktop-r1 |
| 8    | Quick Chat                                          | missing           | Own chat surface routed to existing shell, shortcut conflict and disposal                                        | desktop-r1 |
| 9    | Permission guides, presence and auxiliary windows   | in progress       | Denied/granted/unknown plus real window receipts                                                                 | desktop-r2 |
| 10   | Virtual camera and webcam configuration             | missing; deferred | System-extension approval may require Apple and Steve; no implementation started                                 | desktop-r1 |

## Measurement

No screen has a style-score yet. The initial slice changes contracts and native surface adapters; a scored desktop reference and packaged matching surface are not available in this worktree. No fidelity claim. Every rendered surface requires a packaged-app receipt and style-score (or an explicit failed/unavailable score reason) before visual acceptance.

## Desktop-r1 implementation evidence

Owned modules now provide the detection/notification/new-note capture/end path. The Rust watcher forwards call-end events and preserves calendar deduplication across unchanged refreshes. The host controller reads the existing authenticated calendar action and maps event records separately from note records. The Electron adapter owns a dedicated tray, safe local notice/dock/corner/chat-launcher windows and opt-in corner sampling. These remain partial until the integrator connects the main desktop host.

Scoped checks include complete synthetic microphone+system chunks/finish, denied permissions, delayed note creation/account replacement, stale callbacks, unrelated end events, scheduled end, calendar paging/snapshots, helper disconnect and cleanup. Private packaged fixture receipts contain real inactive window rasters, navigation actions and a tray menu. They do not establish the main product or live capture.

| Changed screen               | Style-score | Reason                                                                                                 |
| ---------------------------- | ----------- | ------------------------------------------------------------------------------------------------------ |
| Meeting ask-to-record notice | unavailable | No matched original desktop capture/DOM reference in the native-window fixture harness                 |
| Meeting end prompt           | unavailable | No matched original desktop capture/DOM reference in the native-window fixture harness                 |
| Reminder notice              | unavailable | No matched original desktop capture/DOM reference in the native-window fixture harness                 |
| Listening right-edge dock    | unavailable | No matched original desktop capture/DOM reference in the native-window fixture harness                 |
| Hot corner                   | unavailable | No matched original desktop capture/DOM reference in the native-window fixture harness                 |
| Quick Chat launcher          | unavailable | Optional input delegates to the shell; root submission wiring and matched reference remain missing     |
| Menu bar tray                | unavailable | Native menu has no paired style-score reference/export; real menu behavior covered by packaged fixture |

Unavailable is not a pass. No visual fidelity or complete-desktop claim. Permission guides, companion presence, screen-share/privacy indicators, deeper Quick Chat, helper configuration, demo/auxiliary windows and local ASR remain source-atlas obligations. The virtual-camera system extension remains unstarted.

## Desktop-r2 in progress

The image-preview adapter accepts only host-supplied PNG bytes, starts a mouse-transparent window, fits it alongside its anchor and invalidates delayed loads on hide or revocation. The first runtime fixture failed the packaged-app check; the corrected fixture passes with an actual decoded local image, hidden unfocused window and disposal. This is fixture evidence; the main host capture source is not wired.

| Changed screen      | Style-score | Reason                                                                                                                                 |
| ------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Local image preview | unavailable | No paired desktop image-preview capture and matched source image for the scorer. The own-image packaged fixture proves rendering only. |

Permission/presence/privacy adapters remain in progress. No image or native content-protection flag establishes guaranteed exclusion from operating-system capture.

Settings spotlight now accepts explicit frontmost-window bounds, clips the cutout to the supplied display and hides when settings are absent or inactive. It never opens Settings or requests access. The existing native settings watcher remains the main host connection. Two lifecycle checks and a real packaged fixture cover the local overlay; no native Settings tracking was run.

| Changed screen       | Style-score | Reason                                                                                                                                 |
| -------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Permission spotlight | unavailable | No paired desktop settings/spotlight reference in the isolated fixture. Bounds are synthetic; no live permission interaction occurred. |
