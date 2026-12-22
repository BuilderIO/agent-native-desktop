// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- This module bounds an ephemeral Electron request intent.
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
  appSessionProfileId,
} from "@agent-native/shell/appProfile";
import type { WebFrameMain } from "electron";
import * as Electron from "electron";

export type DisplayCaptureSurface = "monitor" | "window";
export type DisplayCaptureIntent = {
  surface: DisplayCaptureSurface;
  expiresAt: number;
  expired?: boolean;
  width?: number;
  height?: number;
  displayId?: string;
};

const intents = new WeakMap<WebFrameMain, DisplayCaptureIntent>();
const INTENT_TTL_MS = 2_000;
const clipsSessions = new WeakSet<object>();

/** Called only when the browser-session owner registers a catalog app partition. */
export function registerDisplayCaptureSession(session: object, scope: string): void {
  const entry = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (candidate) => candidate.appId === "clips",
  );
  try {
    const identity: unknown = JSON.parse(scope);
    if (
      entry &&
      Array.isArray(identity) &&
      identity.length === 2 &&
      typeof identity[0] === "string" &&
      typeof identity[1] === "string" &&
      appSessionProfileId(identity[1]) === appSessionProfileId(entry.profileId)
    )
      clipsSessions.add(session);
  } catch {
    // Invalid scopes cannot become a capture owner.
  }
}

export function isClipsCaptureSession(session: object): boolean {
  return clipsSessions.has(session);
}

export function isClipsAppUrl(address: string): boolean {
  const entry = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (candidate) => candidate.appId === "clips",
  );
  if (!entry) return false;
  try {
    const url = new URL(address);
    const base = new URL(entry.url);
    const prefix = base.pathname.replace(/\/$/, "");
    return (
      url.origin === base.origin &&
      !url.username &&
      !url.password &&
      (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))
    );
  } catch {
    return false;
  }
}

export function prepareDisplayCaptureIntent(
  frame: WebFrameMain,
  intent: DisplayCaptureIntent,
): void {
  const contents = Electron.webContents.fromFrame(frame);
  if (!contents || contents.mainFrame !== frame || contents.isDestroyed()) return;
  const onNavigation = (
    _event: Electron.Event,
    _url: string,
    _inPlace: boolean,
    isMainFrame: boolean,
  ) => {
    if (!isMainFrame) return;
    intents.delete(frame);
    contents.off("did-start-navigation", onNavigation);
  };
  contents.on("did-start-navigation", onNavigation);
  setTimeout(() => {
    const current = intents.get(frame);
    if (current === intent) intents.set(frame, { ...current, expired: true });
    contents.off("did-start-navigation", onNavigation);
  }, INTENT_TTL_MS);
  intents.set(frame, intent);
}

export function consumeDisplayCaptureIntent(frame: WebFrameMain): DisplayCaptureIntent | undefined {
  const intent = intents.get(frame);
  intents.delete(frame);
  return intent && (intent.expired || intent.expiresAt < Date.now())
    ? { ...intent, expired: true }
    : intent;
}
