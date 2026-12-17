import { useSyncExternalStore } from "react";
import { source } from "./sourceClient";

export type NativeWindowMode = "side-by-side" | "off";

async function nativeWindowMode(mode?: NativeWindowMode): Promise<NativeWindowMode> {
  const reply = await source({
    action: "nativeWindow",
    ...(mode ? { nativeWindowMode: mode } : {}),
  });
  return reply.nativeWindowMode ?? "side-by-side";
}

/** The process names of the native apps the desktop docks or tiles beside the shell. */
const nativeProcessNames: Readonly<Record<string, string>> = {
  appflowy: "AppFlowy",
  dbeaver: "DBeaver",
  "agent-native-git": "Agent Native Git",
};
export const nativeProcessName = (appId: string) => nativeProcessNames[appId];

let sharedMode: NativeWindowMode = "side-by-side";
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
