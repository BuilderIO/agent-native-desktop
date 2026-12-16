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

function desktopStore() {
  return (
    globalThis as typeof globalThis & {
      launcherPackages?: { ensure?: unknown; enabledByDefault?: boolean };
    }
  ).launcherPackages;
}

// Only an explicit "1" counts. A saved "0" from the removed Labs switch is ignored.
function launcherChoice() {
  try {
    return globalThis.localStorage?.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function readLauncherPreview() {
  return (
    desktopStore()?.enabledByDefault === true ||
    import.meta.env.VITE_AGENT_NATIVE_LAUNCHER === "1" ||
    launcherChoice()
  );
}

// A default layout is not evidence that a fresh profile has completed setup.
export function skipLauncherSetup() {
  return import.meta.env.VITE_AGENT_NATIVE_LAUNCHER === "1" || launcherChoice();
}

export function useSkipLauncherSetup() {
  return useSyncExternalStore(subscribe, skipLauncherSetup, skipLauncherSetup);
}

export function hasDesktopStore() {
  return typeof desktopStore()?.ensure === "function";
}

// The first T3 open may be several launches after onboarding.
const exploreKey = "agent-native:explore-without-ai";
let exploring: boolean | undefined;
export function setExploringWithoutAI(value: boolean) {
  exploring = value;
  writeLocalStorageValue(exploreKey, value, false, Schema.Boolean);
}
export function exploringWithoutAI() {
  return exploring ?? readLocalStorageValue(exploreKey, false, Schema.Boolean);
}

export function finishStoreOnboarding() {
  if (!hasDesktopStore()) return false;
  try {
    if (globalThis.localStorage.getItem(key) === null) enableLauncherPreview();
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

export function enableLauncherPreview() {
  writeLocalStorageValue(key, 1, 0, mode);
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
