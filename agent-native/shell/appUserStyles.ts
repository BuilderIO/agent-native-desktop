import { useSyncExternalStore } from "react";

export const APP_USER_STYLES_KEY = "agent-native:app-user-styles:v1";
export const APP_USER_STYLE_MAX_BYTES = 64 * 1024;

type Layer = { readonly css: string; readonly previous: string };
type Layers = Readonly<Record<string, Layer>>;

const EMPTY_LAYER: Layer = { css: "", previous: "" };
const listeners = new Set<() => void>();
let cache: { raw: string | null; layers: Layers } | null = null;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readLayers(): Layers {
  const raw = storage()?.getItem(APP_USER_STYLES_KEY) ?? null;
  if (cache?.raw === raw) return cache.layers;
  let layers: Layers = {};
  try {
    const saved: unknown = raw === null ? null : JSON.parse(raw);
    if (saved && typeof saved === "object") {
      layers = Object.fromEntries(
        Object.entries(saved).flatMap(([key, value]) => {
          const layer = value as Partial<Layer> | null;
          return typeof layer?.css === "string" && typeof layer.previous === "string"
            ? [[key, { css: layer.css, previous: layer.previous }]]
            : [];
        }),
      );
    }
  } catch {
    /* A corrupt value means no customization; the hosted original is unaffected. */
  }
  cache = { raw, layers };
  return layers;
}

function writeLayers(layers: Layers) {
  const live = Object.fromEntries(
    Object.entries(layers).filter(([, layer]) => layer.css !== "" || layer.previous !== ""),
  );
  storage()?.setItem(APP_USER_STYLES_KEY, JSON.stringify(live));
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === APP_USER_STYLES_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * User CSS is injected into the app's own guest page, so it can restyle but never reach the
 * network: no @import, and url() only for inline data. It cannot change the hosted backend,
 * the session, or what the account may read.
 */
export function validateAppUserCss(css: string): "ok" | "too-large" | "blocked" {
  if (new TextEncoder().encode(css).length > APP_USER_STYLE_MAX_BYTES) return "too-large";
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  if (
    /\\|@import|image-set|cross-fade|paint\s*\(|(?<![-\w])src\s*\(|expression\s*\(|javascript:|<\/?style|<script|behavior\s*:/i.test(
      bare,
    )
  )
    return "blocked";
  for (const match of bare.matchAll(/url\(\s*(['"]?)\s*([^)'"]*)/gi)) {
    if (!/^data:/i.test(match[2] ?? "")) return "blocked";
  }
  return "ok";
}

const AUTH_PATH =
  /(^|[/_.-])(login|log-in|signin|sign-in|signup|sign-up|auth|oauth|consent|authorize|connect|sso|callback|invite)([/_.-]|$)/i;

/**
 * A style stays inside the app's own mount path (sibling apps share an origin) and never applies
 * to sign-in, consent or off-origin pages (SSO providers), so it cannot hide or reshape a
 * permission prompt.
 */
export function appUserStyleAppliesTo(pageUrl: string, appUrl: string): boolean {
  try {
    const page = new URL(pageUrl);
    const app = new URL(appUrl);
    const mount = app.pathname.replace(/\/$/, "");
    const path = decodeURIComponent(page.pathname);
    return (
      page.origin === app.origin &&
      (path === mount || path.startsWith(`${mount}/`)) &&
      !AUTH_PATH.test(path)
    );
  } catch {
    return false;
  }
}

export function readAppUserStyle(appKey: string): Layer {
  return readLayers()[appKey] ?? EMPTY_LAYER;
}

/** Saves a layer and keeps the one before it, so a single Undo always works. */
export function applyAppUserStyle(appKey: string, css: string): boolean {
  const next = css.trim();
  if (validateAppUserCss(next) !== "ok") return false;
  const current = readAppUserStyle(appKey);
  if (current.css === next) return true;
  writeLayers({ ...readLayers(), [appKey]: { css: next, previous: current.css } });
  return true;
}

/** Swaps back to the previous layer; undoing twice redoes. Reset is applyAppUserStyle(key, ""). */
export function undoAppUserStyle(appKey: string) {
  const current = readAppUserStyle(appKey);
  writeLayers({ ...readLayers(), [appKey]: { css: current.previous, previous: current.css } });
}

export function useAppUserStyle(appKey: string): Layer {
  return useSyncExternalStore(
    subscribe,
    () => readAppUserStyle(appKey),
    () => EMPTY_LAYER,
  );
}
