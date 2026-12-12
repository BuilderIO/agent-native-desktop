# App launcher preview

The preview opens My Apps on a fresh profile. Account setup remains available from chat and Settings. The standard client keeps its chat landing page. Direct thread and workspace app links keep their routes.

- Desktop uses `VITE_AGENT_NATIVE_LAUNCHER=1` at build time and `AGENT_NATIVE_LAUNCHER=1` in Electron. The Apple silicon preview builder sets both and gives the app its own identity and profile. Settings > Labs > App launcher overrides the landing page on this device. Turning it off restores chat navigation and keeps installed apps and editor settings. The preview still supports opening account setup manually.
- The desktop launcher puts Home, Chats and live app tabs in the title bar. Back to apps leaves the chat drawer. Side chat uses a bottom composer. The original sidebar app list returns when the Labs switch is off.
- Mobile uses `EXPO_PUBLIC_AGENT_NATIVE_LAUNCHER=1`. Only editors with an HTTPS launch URL can open. To serve approved web packages, set `EXPO_PUBLIC_LAUNCHER_WEB_BASE` to an HTTPS URL template with a separate `{id}` subdomain and `{version}` path. Leave the flag unset to use the existing tabs.

Desktop package checks compare downloaded files with publisher versions pinned in the catalog. A new version needs a reviewed catalog change. Editor overlays are local to the viewport. A recipe shares tool settings. It contains no executable code or document data.
