# Local native capability bridge

Desktop authenticates a selected workspace using its private `.agent-native/dev-gateway.json` and the existing `/_workspace/manifest` contract. An app requests microphone routing by including `native: { uses: ["audio.input@1"] }` in its manifest entry. Desktop asks for that app's approval and stores the grant locally, keyed by the canonical workspace folder and app ID.

A granted workspace receives a mode-0600 `.agent-native/native-bridge.json`. Server-side app actions call `localAudioInput(root, appId, "status")` or `localAudioInput(root, appId, "set-enabled", boolean)` from `@agent-native/native/local`. Both UI actions and agents use these same app actions. Never send bridge credentials to an iframe or browser. The packaged macOS app also ships this client under `Contents/Resources/native/sdk/local/client.ts` for independent local app servers.

The host validates the gateway identity and live capability declaration on calls and while a policy is active. Gateway rotation revokes the old bridge; use Native settings' Retry local to reconnect. Only one app can own an active lock. The private socket exposes routing operations only, not arbitrary helper commands. The Core Audio helper is bundled by CI and communicates exclusively through inherited pipes. No downloaded native code runs.

The menu bar belongs to Desktop, not the app's webview. A closed window preserves it; a full Desktop quit stops the helper. The menu supports revoking local grants and opting Desktop into launch at login. Local app servers must manage their own lifecycle; their gateway must be available before reconnecting.
