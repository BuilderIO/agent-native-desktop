# Personal local apps

On macOS, connect a running local app workspace through **Settings → Native → Add local workspace**. Its apps appear in the sidebar and stay on this Mac. Connecting a workspace does not publish it.

A local app can request Desktop's `audio.input@1` capability. After you approve that app, it can read the current input and turn a built-in microphone lock on or off. Desktop supplies the menu bar control and keeps enforcing the choice when its window closes. Quitting Desktop stops enforcement. Use the menu bar's **Revoke local microphone access** to remove the grants.

The lock changes the system's default input without recording audio or requesting microphone permission. An app explicitly configured to use a Bluetooth microphone can still activate that microphone; select **System default** or the MacBook microphone in that app.

This is the first supported native capability for personal local apps. It does not authorize arbitrary native executables, screen capture, or audio recording.

## Moving an app you made

An app you created in the launcher can leave this Mac as a plain folder. Choose **Export to folder…** from the app's menu and pick where it should go. Desktop writes the last saved version into a new subfolder there and never overwrites anything. Unsaved draft changes are not included.

**Import app** on the launcher home takes such a folder and adds it as an unsaved draft. Nothing runs until you preview it and save it. Folders with links, hidden files or oversized files are refused. Neither action touches the network or GitHub.
