import { createContext, useSyncExternalStore } from "react";
import * as Schema from "effect/Schema";
import { subscribeLocalStorageKey, writeLocalStorageValue } from "../hooks/useLocalStorage";

export const LauncherSideChatContext = createContext(false);

const key = "agent-native:launcher-preview";
const mode = Schema.Literals([0, 1]);

export function readLauncherPreview() {
  try {
    const saved = globalThis.localStorage?.getItem(key);
    if (saved === "1" || saved === "0") return saved === "1";
  } catch {
    // A blocked storage area still allows the build's default navigation.
  }
  return import.meta.env.VITE_AGENT_NATIVE_LAUNCHER === "1";
}

function subscribe(listener: () => void) {
  return subscribeLocalStorageKey(key, listener);
}

export function useLauncherPreview() {
  return useSyncExternalStore(subscribe, readLauncherPreview, readLauncherPreview);
}

export function setLauncherPreview(enabled: boolean) {
  writeLocalStorageValue(key, enabled ? 1 : 0, 0, mode);
}

type Location = { pathname: string; search: { newThread?: boolean } };

export function isLauncherIndex(location: Location) {
  return location.pathname === "/" && location.search.newThread !== true;
}

export function isLauncherHome(location: Location) {
  return readLauncherPreview() && isLauncherIndex(location);
}
