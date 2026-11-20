# Native bridge v1

Hosted apps use `window.agentNativeNative` (or the typed accessor exported by
`@agent-native/shell/nativeBridge`). The [contract](../../packages/contracts/src/nativeBridge.ts)
defines every method, input, result, capability, permission and error. Call
`getCapabilities()` first: unsupported namespaces return `UNSUPPORTED`, never a
simulated success. OS support, build entitlements and user permission are distinct.

## Boundary and flow

Reuse the companion's WebView injection, `ReactNativeWebView.postMessage`, and
response injection alongside the existing evaluator. Requests carry
`{t:"an-native",version:1,id,session,method,params}`. Responses echo the id and
contain `ok,value` or `ok:false,error:{code,message}`. Events use the same tag
with `event:{capability,value}`. Subscriptions are per document and capability;
foreground listeners reconcile durable state through `audio.status`.

Only the top document receives a per-load session token. The host checks the
native message URL against the current document, the exact HTTPS origin
`https://labs.agent-native.com`, and the selected app's path boundary. No wildcard
subdomains, page-supplied origins, redirects to other apps, or subframe injection.
Same-origin script has the page's authority; this is not an XSS isolation layer.
Reload/navigation cancels pending delivery and clears subscriptions. Inputs,
outputs, message size and concurrent calls are bounded. Version mismatch is an
explicit error. The SDK rejects pending calls on page exit and times out lost replies.

Permissions are shell-owned, scoped to app mount and capability for the mounted
document; sensitive calls require foreground native consent and OS authorization.
The page never displays an OS permission prompt itself. Revocation stops owned
capture/activities and clears the document grant. Haptics and lifecycle need no
OS grant. Notification permission remains an OS-wide setting, but each app must
also receive shell consent. No app can control another app's recording or activity.

## Capture and suspension

`audio.start({sampleRate,channels,chunkSeconds,upload?})` returns a recording id;
pause/resume/stop/delete address it. Only one native recording owns the microphone.
The shell says: “Record microphone audio for this app? Recording continues when
you switch apps or lock your phone. Stop recording from this app. If configured,
audio is sent to this app's server.” iOS shows its microphone indicator. Permission
does not authorize capturing other apps' audio or recording after force-quit.

AVAudioSession `playAndRecord` and AVAudioEngine write converted PCM chunks to
Application Support, with file protection permitting access after first unlock.
Chunk duration is measured in audio frames, not JS timers. Completed files are
atomically finalized and survive WebView suspension/unmount. `status` includes
chunk ids, sizes and upload acknowledgments, never native paths or bearer tokens.
Calls/Siri and route/engine changes finalize a partial chunk and enter interrupted
state; resume is explicit in foreground with a rebuilt engine. Pausing releases
the session. Disk/engine errors stop capture and remain observable through status.
On relaunch, completed chunks remain and readable partial CAF files are recovered;
recording never restarts silently. Delete is explicit; storage quotas stop capture
instead of silently deleting unacknowledged audio.

Optional upload uses native background URLSession file-upload tasks, a same-origin
HTTPS endpoint and bearer token supplied at start. No JS wake-up is required.
Each PUT carries recording/chunk ids for server deduplication; server 2xx alone
acknowledges upload. iOS controls scheduling, retries and termination behavior;
force-quit stops capture and may cancel transfers. Tokens stay out of manifests,
events and logs. Redirects are unsuitable for bearer upload endpoints: background
URLSession follows them automatically, so servers must serve the supplied URL
directly. Failed transfers keep files for reconciliation and a later retry flow.

## Lock screen

`liveActivity.start/update/end` uses a small title/subtitle, optional Unix-ms start
time, progress in 0…1 and up to three action links constrained to this app mount.
The native SwiftUI widget renders lock-screen and Dynamic Island expanded,
compact and minimal states. Timers use native date rendering without JS ticks.
Links return through the shell to the selected app; they do not execute arbitrary
native commands. Start requires foreground and ActivityKit authorization; updates
and end address activities owned by this app. OS limits, dismissal and stale
state can outlive a WebView; Live Activities are not permanent overlays.

The extension is added to the existing Expo widget target, preserving its EAS
configuration. Personal Team builds (including `agent-native-install`) omit that
target and advertise Live Activities unavailable. Audio remains supported there.
Android advertises audio and Live Activities unavailable until native Android
implementations exist. Web/desktop can adopt the same contract independently.

## Offline support: storage, network, lifecycle

The web layer owns inbox data, optimistic actions, the outbox and its service worker.
The shell supplies what the page cannot: storage that outlives WKWebView eviction,
and OS network and foreground signals.

`storage.get/set/delete/list` is a string key-value store in a native SQLite database
(`hosted-app-storage.db`), not WKWebView storage. Each app mount is its own namespace,
keyed by exact origin and path, so an app sees only its own keys, and it is reachable
only from that app's own hosted document like every other call. Keys are 1-256 chars; a
value is at most 1 MiB of UTF-8 (`VALUE_TOO_LARGE`); an app holds at most 20 MiB of keys
plus values (`QUOTA_EXCEEDED`, nothing is evicted). `list(prefix)` returns keys in order,
at most 1000, with `truncated`. Limits are in `getCapabilities().storage.limits`. Only
`storage.set` may exceed the 16 KiB message cap, up to 7 MiB for JSON escaping. Storage
is not cleared at sign-out; apps delete their own keys.

Events: `subscribe("lifecycle")` delivers `lifecycle.state` `{state:"foreground"|"background",
appState}` on real transitions (iOS `inactive` is ignored). `subscribe("device")` delivers
`device.network` `{online, type}` where type is `wifi|cellular|ethernet|bluetooth|vpn|other|none|unknown`;
`device.getNetwork()` reads the same value. Each mounted page, including those kept hidden by
the app pool, receives its own events if it subscribed, but a suspended process delivers them
only once it resumes, so pages reconcile with `getNetwork()` on foreground. On iOS `online`
means a usable path exists, not that the server is reachable.

`backgroundSync.request({tag})` is reserved. The capability reports unsupported, so calls
return `UNSUPPORTED`. A real version needs BGTaskScheduler (`expo-background-task`, a native
rebuild) and a way to run the web layer's outbox, which lives in WKWebView IndexedDB that
a headless task cannot reach. Until the web layer can sync from native-visible state,
use the `lifecycle` foreground event.

Haptics and local notification scheduling/cancellation are thin Expo wrappers. Device locked
and battery values are nullable because background is not proof of lock. Push registration,
share/files, exact locked state, battery events, transcription, upload retry/token renewal, and
remote ActivityKit push updates are reserved typed methods or fields and advertise
unavailable until implemented.

Development fixture: launch with `EXPO_PUBLIC_NATIVE_BRIDGE_TEST=1` in a development build to open
a local page under a dedicated fixture mount that exercises each call and logs events.

References: [Expo SDK 58](https://expo.dev/changelog/sdk-58),
[local modules](https://docs.expo.dev/modules/get-started/),
[extensions and EAS](https://docs.expo.dev/build-reference/app-extensions/),
[ActivityKit](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities),
[background URLSession](https://developer.apple.com/documentation/foundation/downloading-files-in-the-background).
