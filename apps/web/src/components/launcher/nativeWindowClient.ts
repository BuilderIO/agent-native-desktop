import { useSyncExternalStore } from "react";
import { appflowyLaunch } from "./appflowyClient";
import { dbeaverLaunch } from "./dbeaverClient";
import { gitLaunch } from "./gitDesktopClient";
import { source } from "./sourceClient";

export type NativeWindowMode = "side-by-side" | "off";

async function nativeWindowMode(mode?: NativeWindowMode): Promise<NativeWindowMode> {
  const reply = await source({
    action: "nativeWindow",
    ...(mode ? { nativeWindowMode: mode } : {}),
  });
  return reply.nativeWindowMode ?? "side-by-side";
}

export function nativeLauncher(appId: string) {
  switch (appId) {
    case "appflowy":
      return appflowyLaunch;
    case "dbeaver":
      return dbeaverLaunch;
    case "agent-native-git":
      return gitLaunch;
    default:
      return undefined;
  }
}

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
