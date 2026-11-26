import { useSyncExternalStore } from "react";

import type { PaneGuest } from "./paneRequest";

/** What the open thread's app panel tells the app view host to show over the screen. */
export interface AppSurface {
  readonly key: string;
  readonly baseUrl: string;
  readonly name: string;
  /** False while the chat is showing: the page is slid away and takes no touches. */
  readonly interactive: boolean;
  readonly split?: boolean;
  /** While split, the chat column's right edge in window points: the chat's controls stay left of it. */
  readonly chatRight?: number;
  readonly latestReply: string | null;
  readonly onBack: () => void;
  readonly onReload: () => void;
  /** Slides the app away for the chat; only meaningful while it is not split. */
  readonly onChat: () => void;
}

export interface SurfaceFrame {
  readonly top: number;
  readonly bottom: number;
  readonly left?: number;
  readonly right?: number;
}

let surface: AppSurface | null = null;
// The layer sits above every screen, and a screen that is not showing is frozen and cannot take
// its surface away: the live workspace tab host says whether the chat's tab shows.
let visible = true;
let frame: SurfaceFrame | null = null;
const backgrounds = new Map<string, string>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const publishAppSurface = (next: AppSurface | null) => {
  surface = next;
  emit();
};
/** Withdraws the surface only if it is still this thread's: a newer thread may have taken over. */
export const withdrawAppSurface = (key: string) => {
  if (surface?.key === key) publishAppSurface(null);
};
/** The last known frame stays after the surface leaves, so hidden pages keep their size. */
export const setSurfaceFrame = (next: SurfaceFrame) => {
  if (
    frame &&
    frame.top === next.top &&
    frame.bottom === next.bottom &&
    frame.left === next.left &&
    frame.right === next.right
  )
    return;
  frame = next;
  emit();
};
export const setAppSurfaceVisible = (next: boolean) => {
  if (visible === next) return;
  visible = next;
  emit();
};
export const useAppSurface = () =>
  useSyncExternalStore(subscribe, () => (visible ? surface : null));
export const useSurfaceFrame = () => useSyncExternalStore(subscribe, () => frame);

export const setAppBackgroundColor = (baseUrl: string, color: string | null) => {
  const previous = backgrounds.get(baseUrl) ?? null;
  if (previous === color) return;
  if (color === null) backgrounds.delete(baseUrl);
  else backgrounds.set(baseUrl, color);
  emit();
};

export const useAppBackgroundColor = (baseUrl: string | null) =>
  useSyncExternalStore(subscribe, () => (baseUrl ? (backgrounds.get(baseUrl) ?? null) : null));

/** Sampled background of the currently showing full-screen app, for Safari-style chrome blending. */
export const useActiveAppBackgroundColor = () =>
  useSyncExternalStore(subscribe, () => {
    if (!visible || !surface || !surface.interactive || surface.split) return null;
    return backgrounds.get(surface.baseUrl) ?? null;
  });

/** Hooks each hosted page offers to the screens around it. */
export interface AppViewControls {
  /** Takes the picture of the page, then runs `action` without waiting on a slow capture. */
  readonly leave: (action: () => void) => void;
  readonly guest: PaneGuest;
}
const controls = new Map<string, AppViewControls>();
export const registerAppViewControls = (baseUrl: string, value: AppViewControls) => {
  controls.set(baseUrl, value);
  return () => {
    if (controls.get(baseUrl) === value) controls.delete(baseUrl);
  };
};
export const getAppViewControls = (baseUrl: string) => controls.get(baseUrl) ?? null;
