import type { ShellAppEntry } from "@agent-native/shell";

export interface AppShortcutOpenRequest {
  readonly requestId: string;
  readonly appKey: string | null;
}

/** Everything one global app-shortcut open needs from the route, so the tab rules are testable. */
export interface AppShortcutOpenDeps {
  readonly entries: ReadonlyArray<ShellAppEntry>;
  readonly appKeyOf: (entry: ShellAppEntry) => string;
  /** Releases the launcher editor tab, its side chat and its panel, as a tab click does. */
  readonly releaseEditor: () => void;
  readonly openThread?: (entry: ShellAppEntry) => Promise<boolean>;
  readonly openApp: (entry: ShellAppEntry) => Promise<unknown>;
  readonly focusApp: () => void;
  readonly closeApp: () => Promise<unknown>;
  readonly selectedAppKey: () => string | null;
  /** A settings or other modal route is covering the app host, so it must be dismissed. */
  readonly modalOpen: boolean;
  readonly leaveModal: () => Promise<unknown>;
  readonly acknowledge: (ack: AppShortcutOpenRequest & { opened: boolean }) => Promise<unknown>;
}

/**
 * Lands one main-owned shortcut request on its app tab, then reports whether that app is the
 * selection. The launcher editor is released first: otherwise its side chat stays visible beside
 * the app and the shortcut would not match clicking the same tab. An unknown app key leaves the
 * editor alone, because nothing was opened to replace it.
 */
export async function handleAppShortcutOpen(
  request: AppShortcutOpenRequest,
  deps: AppShortcutOpenDeps,
): Promise<void> {
  let opened = false;
  try {
    const entry = deps.entries.find((candidate) => deps.appKeyOf(candidate) === request.appKey);
    const route = entry && deps.openThread;
    if (request.appKey === null) {
      deps.releaseEditor();
      await deps.closeApp();
    } else if (entry && route) {
      opened = await route(entry);
    } else if (entry) {
      deps.releaseEditor();
      await deps.openApp(entry);
    }
    opened = (!route || opened) && deps.selectedAppKey() === request.appKey;
    if (opened && !route && deps.modalOpen) await deps.leaveModal();
    if (entry && opened && deps.selectedAppKey() === request.appKey) deps.focusApp();
  } catch {
    opened = false;
  }
  await deps.acknowledge({ ...request, opened }).catch(() => {});
}
