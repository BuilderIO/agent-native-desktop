# Remove "Signing in with accounts.google.com" bar

- Repo: builderio/agent-native-desktop (owner of the bar: `agent-native/shell/WorkspaceApps.tsx`)
- Change: removed the gray banner shown above the embedded page during foreign-host sign-in. The header back arrow (`Back to <app>`) is untouched.
- Test: `WorkspaceApps.test.ts` "does not render a sign-in banner above the guest page" (failed before the change, passes after).
- No i18n strings existed for the bar (copy was hardcoded), so nothing to remove in locales.
- Reaching Steve's desktop: the desktop app ships an Electron auto-updater; he receives it with the next desktop release built from main, otherwise he must install that build.
