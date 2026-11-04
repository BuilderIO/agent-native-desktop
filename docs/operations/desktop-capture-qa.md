# Desktop capture QA

Normal launches keep Chromium remote debugging disabled. For a temporary QA session on a notarized macOS copy outside `/Applications`, launch explicitly:

```sh
open -g -n /path/to/QA/Agent-Native.app --args --agent-native-qa-cdp
```

`AGENT_NATIVE_QA_CDP=1` is the equivalent explicit opt-in when supplied to the launched process. The endpoint is fixed to `127.0.0.1:9419`. Caller-supplied Chromium debugging ports, addresses, pipes and allowed origins are removed. Both the executable path and its resolved path must be outside `/Applications`; the gate refuses isolated proof profiles. This mode exposes the signed-in session to other local processes. Close the QA process by its exact PID when the check ends. Never copy a signed-in profile.

The boot code closes an inherited Node inspector before configuring QA. This is not a guarantee against an inspector opened before application JavaScript starts; do not supply Node inspector flags or `NODE_OPTIONS` to a signed-in QA launch. The isolated proof harness is a separate mode.

From the shell's trusted main frame, QA can invoke the same native New Note action as the menu:

```js
await window.desktopBridge.native.newMeetingNote("QA-capture-<time> QA test");
```

The title is required, at most 200 characters, and cannot contain control characters. Guest frames cannot invoke this action. It creates a note and starts the native capture controller using the active workspace session; a rejected operation is an error, not a successful recording. A note can already exist when native startup fails: locate the tagged item before retrying or starting a differently titled test, and include it in cleanup. Use only a tagged item created for this run in the operator's personal space, notify nobody, stop the recording, trash the test note, read back its trashed state, and retain a receipt of creation and cleanup.

The hosted note page uses the sandbox bridge `window.agentNativeMeetingRecording.start(noteId)`, `.stop(noteId)` and `.status(noteId)` when present. A bridge failure must remain visible with retry; it must not fall back to browser capture. Browser capture is for web sessions where the bridge is absent. Start succeeds only for the selected note in the live owned app frame. A bridge unit test is not an installed audio-frame or transcript receipt.
