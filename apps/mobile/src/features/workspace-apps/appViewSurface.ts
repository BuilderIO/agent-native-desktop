import { useSyncExternalStore } from "react";

import { flattenThemeColor, isDarkThemeColor } from "../../lib/mobileTheme";
import type { PaneGuest } from "./paneRequest";

/** What the open thread's app panel tells the app view host to show over the screen. */
export interface AppSurface {
  readonly key: string;
  readonly baseUrl: string;
  readonly name: string;
  /** False while the chat covers the app: the page takes no touches. */
  readonly interactive: boolean;
  readonly split?: boolean;
  /** True while the landscape chat sidebar is collapsed and the app fills the width. */
  readonly splitCollapsed?: boolean;
  /** True in portrait drawer mode: the live app stays mounted underneath the flick-up chat drawer. */
  readonly drawerMode?: boolean;
  /** Width reserved by the Duo status corner, for apps that opt into drawing beneath it. */
  readonly duoCornerWidth?: number;
  /** While split, the chat column's right edge in window points: the chat's controls stay left of it. */
  readonly chatRight?: number;
  readonly latestReply: string | null;
  readonly onBack: () => void;
  readonly onReload: () => void;
  /** Opens chat over the app (flick-up drawer in portrait). */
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
// its surface away: the live workspace tab host says whether the chat's tab shows, and the root
// navigator says whether Home (rather than a pushed full-screen route) is on top.
let visible = true;
let routeActive = true;
let surfaceOverlayOpen = false;
let surfaceChromeCollapsed = false;
let frame: SurfaceFrame | null = null;
const backgrounds = new Map<string, string>();
const backgroundKey = (baseUrl: string, appearance: string) => `${baseUrl}\u0000${appearance}`;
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
  // Collapsed chrome belongs to one showing, interactive app; any other surface starts expanded.
  if (!next || next.baseUrl !== surface?.baseUrl || !next.interactive) {
    surfaceChromeCollapsed = false;
  }
  surface = next;
  emit();
};
/** Withdraws only if this exact surface (or key) is still active, preventing portal-to-split handoff races. */
export const withdrawAppSurface = (expected: string | AppSurface) => {
  if (typeof expected === "string") {
    if (surface?.key === expected) publishAppSurface(null);
  } else if (surface === expected) {
    publishAppSurface(null);
  }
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
export const setAppSurfaceRouteActive = (next: boolean) => {
  if (routeActive === next) return;
  routeActive = next;
  emit();
};
/** True while an embedded app shows its own full-surface overlay (e.g. browser Tab Grid or Library). */
export const setAppSurfaceOverlayOpen = (next: boolean) => {
  if (surfaceOverlayOpen === next) return;
  surfaceOverlayOpen = next;
  if (next) surfaceChromeCollapsed = false;
  emit();
};
export const useAppSurfaceOverlayOpen = () =>
  useSyncExternalStore(subscribe, () => surfaceOverlayOpen);
/** True while an embedded app scrolled down and the bottom chat bar and dock tuck away. */
export const setAppSurfaceChromeCollapsed = (next: boolean) => {
  if (surfaceChromeCollapsed === next) return;
  surfaceChromeCollapsed = next;
  emit();
};
export const getAppSurfaceChromeCollapsed = () => surfaceChromeCollapsed;
export const useAppSurfaceChromeCollapsed = () =>
  useSyncExternalStore(subscribe, getAppSurfaceChromeCollapsed);
export const getAppSurface = () => (visible && routeActive ? surface : null);
export const useAppSurface = () => useSyncExternalStore(subscribe, getAppSurface);
export const useSurfaceFrame = () => useSyncExternalStore(subscribe, () => frame);

export const setAppBackgroundColor = (
  baseUrl: string,
  color: string | null,
  appearance = "light",
) => {
  const key = backgroundKey(baseUrl, appearance);
  const previous = backgrounds.get(key) ?? null;
  if (previous === color) return;
  if (color === null) backgrounds.delete(key);
  else backgrounds.set(key, color);
  emit();
};

export const getAppBackgroundColor = (baseUrl: string, appearance = "light") =>
  backgrounds.get(backgroundKey(baseUrl, appearance)) ?? null;

export const useAppBackgroundColor = (baseUrl: string | null, appearance = "light") =>
  useSyncExternalStore(subscribe, () =>
    baseUrl ? getAppBackgroundColor(baseUrl, appearance) : null,
  );

/** Sampled background of the currently showing full-screen app, for Safari-style chrome blending. */
export const useActiveAppBackgroundColor = (appearance = "light") =>
  useSyncExternalStore(subscribe, () => {
    if (!visible || !routeActive || !surface || surface.split) return null;
    if (!surface.interactive && !surface.drawerMode) return null;
    return getAppBackgroundColor(surface.baseUrl, appearance);
  });

/** Keep the native-stack and React Native status bars in sync over light pages in dark mode. */
export function hasDarkStatusBackground(color: string | null, appearance: string) {
  return color ? isDarkThemeColor(flattenThemeColor(color, "#ffffff")) : appearance === "dark";
}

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
