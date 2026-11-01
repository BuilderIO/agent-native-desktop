# Chrome control settings integration

`BrowserControlSettings` accepts an optional `BrowserControlHost`. Omit it until the desktop has an authenticated source and transport: the row then stays disabled and unavailable. The host's `getState()` and `setEnabled(boolean)` return `{status: "unavailable"}` or `{status: "available", enabled: boolean, extensionStatus: "connected" | "read-only" | "unavailable"}`. A host can implement `subscribe` to notify the component of external state/availability changes. Keep this adapter stable across renders.

The desktop host must own persistence, the default-off setting, tool visibility and extension agent-control gating; the UI reports only host acknowledgements. The host must validate authenticated caller context and recheck authorization on operations. Do not accept identity, profile, connection, or authorization from this view. Wire the host to both tool availability and extension agent-control behavior before exposing an available state. Local recording is independent. The component does not enable anything on mount and contains no pairing or approval queue.

Suggested integration patch, after a trusted adapter is available:

```diff
--- a/agent-native/shell/package.json
+++ b/agent-native/shell/package.json
@@
     "./authPolicy": "./authPolicy.ts",
+    "./settings/browserControl": "./settings/browserControl.tsx",
--- a/apps/web/src/components/settings/IntegrationsSettings.tsx
+++ b/apps/web/src/components/settings/IntegrationsSettings.tsx
@@
+import { BrowserControlSettings } from "@agent-native/shell/settings/browserControl";
@@
       <SettingsSection id="browser-agent-access" title="Agent access">
+        <BrowserControlSettings host={trustedBrowserControlHost} />
```

`trustedBrowserControlHost` is a placeholder for the integrator's real desktop bridge adapter, not a renderer-created authority. If it does not yet exist, render `<BrowserControlSettings />` and leave the row unavailable. Choose the final Agent-Native settings mount if integration moves from this upstream page. Add `settings/**/*.ts` and `settings/**/*.tsx` to shell's `tsconfig.json` include when integrating, so the package typecheck covers this directory.

Verification: isolated headless Chromium rendered the real React component with a bundled fixture and simulated host. It verified unavailable host, initial off/read-only, pending enable, connected on acknowledgement, failed disable preserving on, and successful retry. `pnpm --filter @agent-native/shell test settings/browserControl.test.tsx` exercises missing host, host acknowledgement, rejection and retry, concurrent updates, unavailable responses. The live desktop, host authorization, actual tool removal, and extension behavior require integration verification. The fixture uses a simulated host and does not prove those integrations.
