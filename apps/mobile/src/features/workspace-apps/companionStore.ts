import type { EditorTarget } from "./editorCompanion";
import { useSyncExternalStore } from "react";

/** app: the app fills the screen under its header. chat: the chat shows and the page stays alive, hidden. */
export type CompanionMode = "app" | "chat";

export interface Companion {
  readonly editor?: EditorTarget;
  readonly app: string;
  readonly name: string;
  readonly baseUrl: string;
  /** The address the page should be on; a new `loadId` asks the WebView to load it again. */
  readonly url: string;
  readonly loadId: number;
  /** The ask that made this `loadId` was an explicit reload of the page. */
  readonly reload: boolean;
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
  target: Pick<Companion, "editor" | "app" | "name" | "baseUrl" | "url">,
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
    reload: keep ? current.reload : options.reload === true,
    // A launch opens the app; a reload of the page keeps whichever view the person is on.
    mode: current && options.reload === true ? current.mode : "app",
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
  readonly app: Pick<Companion, "editor" | "app" | "name" | "baseUrl">;
  readonly at: number;
} | null = null;

const pendingListeners = new Set<() => void>();
const emitPending = () => {
  for (const listener of pendingListeners) listener();
};

/** An app picked on the home screen, shown in the next chat that opens. */
export const setPendingApp = (
  app: Pick<Companion, "editor" | "app" | "name" | "baseUrl">,
  now = Date.now(),
) => {
  pendingApp = { app, at: now };
  emitPending();
};

/** The picked app, without consuming it. */
const hasPendingApp = (now = Date.now()) =>
  pendingApp !== null && now - pendingApp.at <= PENDING_APP_TTL_MS;

export const usePendingApp = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      pendingListeners.add(listener);
      return () => {
        pendingListeners.delete(listener);
      };
    },
    () => hasPendingApp(),
  );

export function takePendingApp(now = Date.now()) {
  const taken = hasPendingApp(now) ? (pendingApp?.app ?? null) : null;
  pendingApp = null;
  emitPending();
  return taken;
}

let landscapeChatCollapsed = false;
const landscapeCollapseListeners = new Set<() => void>();
const emitLandscapeCollapse = () => {
  for (const listener of landscapeCollapseListeners) listener();
};

export const isLandscapeChatCollapsed = () => landscapeChatCollapsed;

export function setLandscapeChatCollapsed(collapsed: boolean) {
  if (landscapeChatCollapsed === collapsed) return;
  landscapeChatCollapsed = collapsed;
  emitLandscapeCollapse();
}

export function toggleLandscapeChatCollapsed() {
  setLandscapeChatCollapsed(!landscapeChatCollapsed);
}

export function useLandscapeChatCollapsed(): boolean {
  return useSyncExternalStore(
    (listener) => {
      landscapeCollapseListeners.add(listener);
      return () => {
        landscapeCollapseListeners.delete(listener);
      };
    },
    () => landscapeChatCollapsed,
  );
}
