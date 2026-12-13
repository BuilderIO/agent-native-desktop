import { createContext, useSyncExternalStore } from "react";
import * as Schema from "effect/Schema";
import {
  readLocalStorageValue,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";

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

export function hasDesktopStore() {
  return (
    typeof (globalThis as typeof globalThis & { launcherPackages?: { ensure?: unknown } })
      .launcherPackages?.ensure === "function"
  );
}

export function finishStoreOnboarding() {
  if (!hasDesktopStore()) return false;
  try {
    if (globalThis.localStorage.getItem(key) === null) setLauncherPreview(true);
    return readLauncherPreview();
  } catch {
    return false;
  }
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

const chatStyleKey = "agent-native:launcher-chat-style";
const chatStyle = Schema.Literals(["auto", "claude", "chatgpt", "native"]);
export type LauncherChatStyle = typeof chatStyle.Type;

export function readLauncherChatStyle(): LauncherChatStyle {
  return readLocalStorageValue(chatStyleKey, "auto", chatStyle);
}

function subscribeChatStyle(listener: () => void) {
  return subscribeLocalStorageKey(chatStyleKey, listener);
}

export function useLauncherChatStyle(): LauncherChatStyle {
  return useSyncExternalStore(subscribeChatStyle, readLauncherChatStyle, readLauncherChatStyle);
}

export function setLauncherChatStyle(style: LauncherChatStyle) {
  writeLocalStorageValue(chatStyleKey, style, "auto", chatStyle);
}

type Location = { pathname: string; search: { newThread?: boolean } };

export function isLauncherIndex(location: Location) {
  return location.pathname === "/" && location.search.newThread !== true;
}

export function isLauncherHome(location: Location) {
  return readLauncherPreview() && isLauncherIndex(location);
}
