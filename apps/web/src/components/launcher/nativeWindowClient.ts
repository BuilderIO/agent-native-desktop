import { source } from "./sourceClient";

export type NativeWindowMode = "docked" | "side-by-side" | "off";

export async function nativeWindowMode(mode?: NativeWindowMode): Promise<NativeWindowMode> {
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
