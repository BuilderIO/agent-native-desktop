import { useSyncExternalStore } from "react";

/** peek: top panel beside the chat. full: the app fills the screen. bar: one line, page kept alive. */
export type CompanionMode = "peek" | "full" | "bar";

export interface Companion {
  readonly app: string;
  readonly name: string;
  readonly baseUrl: string;
  /** The address the page should be on; a new `loadId` asks the WebView to load it again. */
  readonly url: string;
  readonly loadId: number;
  readonly mode: CompanionMode;
}

export const companionKey = (environmentId: string, threadId: string) =>
  `${environmentId}\u0000${threadId}`;

const companions = new Map<string, Companion>();
const listeners = new Map<string, Set<() => void>>();
let counter = 0;

const emit = (key: string) => {
  for (const listener of listeners.get(key) ?? []) listener();
};

export const getCompanion = (key: string): Companion | null => companions.get(key) ?? null;

export const subscribeCompanion = (key: string, listener: () => void) => {
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
  };
};

/** Shows an app for a thread. A page already on `url` is kept; any other address is a new load. */
export function showCompanion(
  key: string,
  target: Pick<Companion, "app" | "name" | "baseUrl" | "url">,
  options: { readonly reload?: boolean } = {},
): Companion {
  const current = companions.get(key);
  const keep =
    current !== undefined &&
    current.baseUrl === target.baseUrl &&
    current.url === target.url &&
    options.reload !== true;
  const next: Companion = {
    ...target,
    loadId: keep ? current.loadId : ++counter,
    // A launch fills the screen; a later load keeps whatever size the person chose.
    mode: current && current.mode !== "bar" ? current.mode : "full",
  };
  companions.set(key, next);
  emit(key);
  return next;
}

export function setCompanionMode(key: string, mode: CompanionMode) {
  const current = companions.get(key);
  if (!current || current.mode === mode) return;
  companions.set(key, { ...current, mode });
  emit(key);
}

export function closeCompanion(key: string) {
  if (companions.delete(key)) emit(key);
}

export const useCompanion = (key: string): Companion | null =>
  useSyncExternalStore(
    (listener) => subscribeCompanion(key, listener),
    () => getCompanion(key),
  );

const PENDING_APP_TTL_MS = 120_000;
let pendingApp: {
  readonly app: Pick<Companion, "app" | "name" | "baseUrl">;
  readonly at: number;
} | null = null;

/** An app picked on the home screen, shown in the next chat that opens. */
export const setPendingApp = (
  app: Pick<Companion, "app" | "name" | "baseUrl">,
  now = Date.now(),
) => {
  pendingApp = { app, at: now };
};

export function takePendingApp(now = Date.now()) {
  const taken =
    pendingApp !== null && now - pendingApp.at <= PENDING_APP_TTL_MS ? pendingApp.app : null;
  pendingApp = null;
  return taken;
}
