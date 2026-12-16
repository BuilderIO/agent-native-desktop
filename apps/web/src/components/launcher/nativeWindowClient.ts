import { useEffect, useSyncExternalStore } from "react";
import { source } from "./sourceClient";

export type NativeWindowMode = "docked" | "side-by-side" | "off";

async function nativeWindowMode(mode?: NativeWindowMode): Promise<NativeWindowMode> {
  const reply = await source({
    action: "nativeWindow",
    ...(mode ? { nativeWindowMode: mode } : {}),
  });
  return reply.nativeWindowMode ?? "docked";
}

/** Hides a docked native app while its tab is not showing, and puts it back over the pane. */
export const setNativeDockHidden = (nativeProcess: string, nativeHidden: boolean) =>
  source({ action: "nativeWindow", nativeProcess, nativeHidden }).then(
    () => undefined,
    () => undefined,
  );

/** The process names of the native apps the desktop docks or tiles beside the shell. */
const nativeProcessNames: Readonly<Record<string, string>> = {
  appflowy: "AppFlowy",
  dbeaver: "DBeaver",
  "agent-native-git": "Agent Native Git",
};
export const nativeProcessName = (appId: string) => nativeProcessNames[appId];

let sharedMode: NativeWindowMode = "docked";
let modeRequested = false;
const modeListeners = new Set<() => void>();
const publishMode = (next: NativeWindowMode) => {
  if (next === sharedMode) return;
  sharedMode = next;
  for (const listener of modeListeners) listener();
};

function subscribeToMode(listener: () => void) {
  modeListeners.add(listener);
  if (!modeRequested) {
    modeRequested = true;
    void nativeWindowMode().then(publishMode, () => {
      modeRequested = false;
    });
  }
  return () => void modeListeners.delete(listener);
}

/** The desktop's one native window mode, shared by the pane header menu and every native surface. */
export function useNativeWindowMode() {
  const mode = useSyncExternalStore(
    subscribeToMode,
    () => sharedMode,
    () => sharedMode,
  );
  const change = (next: NativeWindowMode) => {
    const previous = sharedMode;
    publishMode(next);
    void nativeWindowMode(next).then(publishMode, () => publishMode(previous));
  };
  return [mode, change] as const;
}

/** A native window belongs to its tab, so it steps aside whenever the tab is not showing. */
export function useNativeDockVisibility(processName: string, visible: boolean) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The native window belongs to this tab, so it follows the tab's visibility.
  useEffect(() => {
    void setNativeDockHidden(processName, !visible);
    return () => void setNativeDockHidden(processName, true);
  }, [processName, visible]);
}
