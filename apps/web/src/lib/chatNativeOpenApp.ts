import type { ShellAppEntry } from "@agent-native/shell";

/** Everything the native open-app event needs from the route, so the routing rule is testable. */
export interface NativeOpenAppDeps {
  readonly entries: ReadonlyArray<ShellAppEntry>;
  /** A settings or other modal route is covering the app host, so it must be dismissed. */
  readonly modalOpen: boolean;
  readonly dismissModal: () => void;
  /** Releases the launcher editor tab and its side chat so the app that opens is not shown beside them. */
  readonly releaseEditor: () => void;
  readonly openApp: (entry: ShellAppEntry) => void;
  readonly openAppSettings: (entry: ShellAppEntry) => void;
  readonly closeApp: () => void;
  readonly openNativeSettings: () => void;
}

const findEntry = (deps: NativeOpenAppDeps, appId: string) =>
  deps.entries.find((candidate) => candidate.appId === appId);

/**
 * Routes one native open-app event. A Voice setup request opens the Voice app's own settings
 * rather than the global native settings page, and every branch that shows an app dismisses a
 * covering modal so the app it opened is actually visible.
 */
export function handleNativeOpenApp(appId: string, deps: NativeOpenAppDeps): void {
  if (appId === "native-settings") {
    deps.openNativeSettings();
    return;
  }
  if (appId === "voice-settings") {
    const voiceEntry = findEntry(deps, "voice");
    if (!voiceEntry) return;
    deps.releaseEditor();
    deps.openAppSettings(voiceEntry);
    if (deps.modalOpen) deps.dismissModal();
    return;
  }
  if (appId === "chat") {
    deps.releaseEditor();
    deps.closeApp();
    deps.dismissModal();
    return;
  }
  const entry = findEntry(deps, appId);
  if (!entry) return;
  deps.releaseEditor();
  deps.openApp(entry);
  if (deps.modalOpen) deps.dismissModal();
}
