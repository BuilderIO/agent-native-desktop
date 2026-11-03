import { IconArrowsMaximize, IconMessageCircle, IconX } from "@tabler/icons-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { EnvironmentId } from "@t3tools/contracts";
import { shellAppKey, type ShellAppEntry } from "./appProfile";

import { workspaceAppEntries, subscribeWorkspaceApps } from "./useWorkspaceAppEntries";
const storageKey = "agent-native.workspace-app";
const headerButton =
  "flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** Beyond this many open apps the least recently used hidden guest is closed. */
export const APP_CACHE_LIMIT = 6;

export interface CachedWorkspaceApp {
  readonly entry: ShellAppEntry;
  readonly environmentId?: EnvironmentId | null;
  guestId: number | null;
  lastUsed: number;
}

/**
 * Move `entry` to the most-recently-used end of a least-recently-used-first list.
 * Returns a new array; the first element is the next eviction candidate.
 */
export function touchCachedApp(
  apps: readonly CachedWorkspaceApp[],
  entry: ShellAppEntry,
  lastUsed: number,
): CachedWorkspaceApp[] {
  const key = shellAppKey(entry);
  const found = apps.find((app) => shellAppKey(app.entry) === key);
  const rest = apps.filter((app) => shellAppKey(app.entry) !== key);
  return [...rest, found ? { ...found, lastUsed } : { entry, guestId: null, lastUsed }];
}

export function removeCachedApp(
  apps: readonly CachedWorkspaceApp[],
  entry: ShellAppEntry,
): CachedWorkspaceApp[] {
  const key = shellAppKey(entry);
  return apps.filter((app) => shellAppKey(app.entry) !== key);
}

/**
 * The least-recently-used entry to evict so a new app fits, skipping protected
 * keys. Returns null when the list is under the limit or every entry is protected.
 */
export function nextCacheEviction(
  apps: readonly CachedWorkspaceApp[],
  protectedKeys: ReadonlySet<string>,
  limit: number = APP_CACHE_LIMIT,
): CachedWorkspaceApp | null {
  if (apps.length < limit) return null;
  for (const app of apps) if (!protectedKeys.has(shellAppKey(app.entry))) return app;
  return null;
}

export type WorkspaceAppMode = "fullPage" | "panel";

interface DesktopNativeBridge {
  closeWorkspaceApps?: () => Promise<boolean>;
  closeWorkspaceApp?: (guestId: number) => Promise<boolean>;
  onAppMemoryPressure?: (listener: () => void) => () => void;
  onWorkspaceAppClosed?: (listener: (guestId: number) => void) => () => void;
}

function desktopNative(): DesktopNativeBridge | undefined {
  return (
    globalThis as typeof globalThis & {
      desktopBridge?: { native?: DesktopNativeBridge };
    }
  ).desktopBridge?.native;
}

function hasPerGuestClose(): boolean {
  return typeof desktopNative()?.closeWorkspaceApp === "function";
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
function lookup(key: string | null) {
  return workspaceAppEntries().find((entry) => shellAppKey(entry) === key) ?? null;
}
let pendingRestoredSelectionKey = (() => {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(storageKey);
  } catch (cause) {
    throw new Error("Unable to read saved workspace app selection", { cause });
  }
})();
let selected = lookup(pendingRestoredSelectionKey);
if (selected) pendingRestoredSelectionKey = null;
let appMode: WorkspaceAppMode = "fullPage";
export function setWorkspaceAppMode(mode: WorkspaceAppMode) {
  if (appMode === mode) return;
  appMode = mode;
  notify();
}
export function useWorkspaceAppMode() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => appMode,
    () => "fullPage" as const,
  );
}
// Least-recently-used first. Only the per-guest bridge mode fills this; the
// legacy bridge closes its guests on every switch.
let cachedApps: CachedWorkspaceApp[] =
  selected && hasPerGuestClose() ? touchCachedApp([], selected, 0) : [];
let cacheEnvironment: EnvironmentId | null = null;
const retiringApps = new Map<string, Promise<boolean>>();
let cacheClock = 0;
let cacheError: string | null = null;
function setCacheError(message: string | null) {
  if (cacheError === message) return;
  cacheError = message;
  notify();
}
function setSelected(entry: ShellAppEntry | null) {
  if (selected === entry) return;
  try {
    if (entry) window.localStorage.setItem(storageKey, shellAppKey(entry));
    else window.localStorage.removeItem(storageKey);
  } catch (cause) {
    throw new Error("Unable to save workspace app selection", { cause });
  }
  selected = entry;
  notify();
}
let selectionRequest = 0;

/** Record the live guest id for an opened app so close and eviction can veto it. */
export function registerWorkspaceAppGuest(entry: ShellAppEntry, guestId: number) {
  const key = shellAppKey(entry);
  const current = cachedApps.find((app) => shellAppKey(app.entry) === key);
  if (!current || current.guestId === guestId) return;
  cachedApps = cachedApps.map((app) =>
    shellAppKey(app.entry) === key ? { ...app, guestId } : app,
  );
  notify();
}

export function forgetWorkspaceAppGuest(guestId: number) {
  const removed = cachedApps.filter((app) => app.guestId === guestId);
  if (!removed.length) return;
  cachedApps = cachedApps.filter((app) => app.guestId !== guestId);
  if (selected && removed.some((app) => shellAppKey(app.entry) === shellAppKey(selected!)))
    setSelected(null);
  notify();
}

async function allowLegacyAppClose(): Promise<boolean> {
  if (!(globalThis as typeof globalThis & { desktopBridge?: unknown }).desktopBridge) return true;
  const native = desktopNative();
  try {
    return (await native?.closeWorkspaceApps?.()) === true;
  } catch {
    return false;
  }
}

// A guest that vetoes close has unsaved state, so it must stay mounted.
async function closeGuest(guestId: number | null): Promise<boolean> {
  if (guestId == null) return false;
  const native = desktopNative();
  if (typeof native?.closeWorkspaceApp !== "function") return false;
  try {
    return (await native.closeWorkspaceApp(guestId)) === true;
  } catch {
    return false;
  }
}

function retireApp(app: CachedWorkspaceApp): Promise<boolean> {
  const key = shellAppKey(app.entry);
  const pending = retiringApps.get(key);
  if (pending) return pending;
  const current = cachedApps.find((candidate) => shellAppKey(candidate.entry) === key);
  if (!current || current.guestId !== app.guestId) return Promise.resolve(false);
  const result = closeGuest(app.guestId).then((closed) => {
    if (closed) {
      cachedApps = cachedApps.filter(
        (candidate) => shellAppKey(candidate.entry) !== key || candidate.guestId !== app.guestId,
      );
      notify();
    }
    return closed;
  });
  retiringApps.set(key, result);
  void result.then(() => {
    if (retiringApps.get(key) === result) retiringApps.delete(key);
  });
  return result;
}

export function setWorkspaceAppEnvironment(environmentId: EnvironmentId | null) {
  if (cacheEnvironment !== environmentId) ++selectionRequest;
  cacheEnvironment = environmentId;
  const hasOtherEnvironment = cachedApps.some(
    (app) => app.environmentId !== undefined && app.environmentId !== environmentId,
  );
  cachedApps = cachedApps.map((app) =>
    app.environmentId === undefined && environmentId !== null ? { ...app, environmentId } : app,
  );
  if (hasOtherEnvironment) setSelected(null);
  notify();
}

async function makeRoom(protectedKeys: ReadonlySet<string>, request: number): Promise<boolean> {
  for (;;) {
    const victim = nextCacheEviction(cachedApps, protectedKeys);
    if (!victim) return true;
    if (request !== selectionRequest) return false;
    if (!(await retireApp(victim))) {
      if (request !== selectionRequest) return false;
      setCacheError(
        "The app has unsaved changes or is not responding. Save your changes before opening another app.",
      );
      return false;
    }
    if (request !== selectionRequest) return false;
  }
}

export async function openWorkspaceApp(entry: ShellAppEntry, mode: WorkspaceAppMode = "fullPage") {
  pendingRestoredSelectionKey = null;
  const validated = lookup(shellAppKey(entry));
  if (!validated) throw new Error("Workspace app is not in the allowed catalog");
  if (hasPerGuestClose()) {
    const request = ++selectionRequest;
    setCacheError(null);
    setWorkspaceAppMode(mode);
    const key = shellAppKey(validated);
    const pending = retiringApps.get(key);
    if (pending) await pending;
    if (request !== selectionRequest) return;
    const previous = cachedApps.find((app) => shellAppKey(app.entry) === key);
    if (previous?.environmentId !== undefined && previous.environmentId !== cacheEnvironment) {
      if (!(await retireApp(previous)) || request !== selectionRequest) {
        setCacheError(
          "This app has unsaved changes in another desktop connection. Return there and save before reopening it here.",
        );
        return;
      }
    }
    if (cachedApps.some((app) => shellAppKey(app.entry) === key)) {
      // A retained guest is already mounted: select it synchronously and paint.
      cachedApps = touchCachedApp(cachedApps, validated, ++cacheClock);
      setSelected(validated);
      notify();
      return;
    }
    const protectedKeys = new Set([key]);
    if (selected) protectedKeys.add(shellAppKey(selected));
    if (!(await makeRoom(protectedKeys, request)) || request !== selectionRequest) return;
    cachedApps = touchCachedApp(cachedApps, validated, ++cacheClock).map((app) =>
      shellAppKey(app.entry) === key && cacheEnvironment !== null
        ? { ...app, environmentId: cacheEnvironment }
        : app,
    );
    setSelected(validated);
    notify();
    return;
  }
  const request = ++selectionRequest;
  if (selected && shellAppKey(selected) !== shellAppKey(validated)) {
    if (!(await allowLegacyAppClose()) || request !== selectionRequest) return;
  }
  setWorkspaceAppMode(mode);
  setSelected(validated);
}

export async function closeWorkspaceApp() {
  pendingRestoredSelectionKey = null;
  if (hasPerGuestClose()) {
    const current = selected;
    if (!current) return;
    const request = ++selectionRequest;
    const cached = cachedApps.find((app) => shellAppKey(app.entry) === shellAppKey(current));
    if (!cached || !(await retireApp(cached)) || request !== selectionRequest) {
      if (request === selectionRequest)
        setCacheError(
          "The app has unsaved changes or is not responding. Save your changes before closing.",
        );
      return;
    }
    cachedApps = removeCachedApp(cachedApps, current);
    setSelected(null);
    notify();
    return;
  }
  const request = ++selectionRequest;
  if (selected && (!(await allowLegacyAppClose()) || request !== selectionRequest)) return;
  setSelected(null);
}

/** Memory pressure closes only hidden guests, and only when they agree to close. */
export async function evictHiddenWorkspaceApps() {
  for (const app of cachedApps) {
    const activeKey = selected ? shellAppKey(selected) : null;
    if (activeKey === shellAppKey(app.entry)) continue;
    await retireApp(app);
  }
}

subscribeWorkspaceApps(() => {
  if (selected && !lookup(shellAppKey(selected))) setSelected(null);
  const restored = lookup(pendingRestoredSelectionKey);
  if (restored) {
    pendingRestoredSelectionKey = null;
    if (hasPerGuestClose()) cachedApps = touchCachedApp(cachedApps, restored, ++cacheClock);
    setSelected(restored);
  }
  // A temporarily unavailable catalog must not discard a guest's unsaved state.
  const allowed = new Set(workspaceAppEntries().map(shellAppKey));
  for (const app of cachedApps) if (!allowed.has(shellAppKey(app.entry))) void retireApp(app);
});

export function useWorkspaceApp() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => selected,
    () => null,
  );
}

export function useWorkspaceAppCache(): readonly CachedWorkspaceApp[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => cachedApps,
    () => [],
  );
}

export function useWorkspaceAppError(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => cacheError,
    () => null,
  );
}

export function selectedWorkspaceAppKey(): string | null {
  return selected ? shellAppKey(selected) : null;
}

function useRegisterGuest(
  entry: ShellAppEntry,
  guestRef: React.RefObject<HTMLElement | null>,
  partition: string | undefined,
) {
  useEffect(() => {
    const guest = guestRef.current;
    if (!guest || !partition) return;
    const register = () => {
      try {
        const id = (
          guest as HTMLElement & { getWebContentsId?: () => number }
        ).getWebContentsId?.();
        if (typeof id === "number") registerWorkspaceAppGuest(entry, id);
      } catch {
        // The guest is not attached yet; dom-ready will try again.
      }
    };
    register();
    guest.addEventListener("dom-ready", register);
    return () => guest.removeEventListener("dom-ready", register);
  }, [entry, guestRef, partition]);
}

export function WorkspaceAppSurface({
  entry,
  environmentId,
  getConfig,
  mode = "fullPage",
  active = true,
}: {
  entry: ShellAppEntry;
  mode?: WorkspaceAppMode;
  active?: boolean;
  environmentId: EnvironmentId | null;
  getConfig: (environmentId: EnvironmentId, profileId: string) => Promise<{ partition: string }>;
}) {
  const guestRef = useRef<HTMLElement | null>(null);
  const [viewError, setViewError] = useState<{ key: string; message: string } | null>(null);
  const [result, setResult] = useState<{ key: string; partition?: string; error?: string } | null>(
    null,
  );
  const key = JSON.stringify([environmentId, shellAppKey(entry)]);
  // The bridge creates the protected session before Electron attaches the guest.
  useEffect(() => {
    if (!environmentId) return;
    let cancelled = false;
    void getConfig(environmentId, entry.profileId).then(
      (config) => {
        if (!config.partition.startsWith("persist:t3code-preview-agent-native-app-")) {
          if (!cancelled) setResult({ key, error: "Invalid app session partition." });
          return;
        }
        if (!cancelled) setResult({ key, partition: config.partition });
      },
      () => {
        if (!cancelled) setResult({ key, error: "Unable to open app." });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [environmentId, entry.profileId, getConfig, key]);
  const current = result?.key === key ? result : null;
  useRegisterGuest(entry, guestRef, current?.partition);
  useEffect(() => {
    const guest = guestRef.current;
    if (!guest || !current?.partition) return;
    const failed = (event: Event) => {
      const details = event as Event & { isMainFrame?: boolean; errorCode?: number };
      if (details.isMainFrame && details.errorCode !== -3)
        setViewError({ key, message: "Unable to load the app page." });
    };
    const blocked = (event: Event) => {
      const detail = (event as CustomEvent<{ guestId?: number; kind?: string }>).detail;
      const id = (guest as HTMLElement & { getWebContentsId(): number }).getWebContentsId();
      if (detail?.guestId === id) {
        const message =
          detail.kind === "timeout"
            ? "Sign-in timed out. Try again."
            : detail.kind === "preparation"
              ? "Unable to prepare app sign-in. Reload the app."
              : "App navigation blocked. Try signing in again.";
        setViewError({ key, message });
      }
    };
    const navigated = () => setViewError(null);
    const closeBlocked = (event: Event) => {
      const detail = (event as CustomEvent<{ guestId: number }>).detail;
      const id = (guest as HTMLElement & { getWebContentsId(): number }).getWebContentsId();
      if (detail?.guestId === id)
        setViewError({
          key,
          message:
            "The app has unsaved changes or is not responding. Save your changes before closing.",
        });
    };
    guest.addEventListener("did-fail-load", failed);
    guest.addEventListener("did-navigate", navigated);
    window.addEventListener("agent-native-app-navigation-error", blocked);
    window.addEventListener("agent-native-app-close-blocked", closeBlocked);
    return () => {
      guest.removeEventListener("did-fail-load", failed);
      guest.removeEventListener("did-navigate", navigated);
      window.removeEventListener("agent-native-app-navigation-error", blocked);
      window.removeEventListener("agent-native-app-close-blocked", closeBlocked);
    };
  }, [key, current?.partition]);
  const modeLabel = mode === "fullPage" ? "Open chat" : "Full page";
  return (
    <div
      className="flex h-full min-h-0 flex-col"
      inert={!active}
      aria-hidden={!active}
      data-workspace-app={shellAppKey(entry)}
    >
      {active ? (
        <header className="drag-region flex h-12 shrink-0 select-none items-center justify-between border-b border-border px-4">
          <span className="font-medium">{entry.displayName}</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label={modeLabel}
              onClick={() => setWorkspaceAppMode(mode === "fullPage" ? "panel" : "fullPage")}
              className={headerButton}
            >
              {mode === "fullPage" ? (
                <IconMessageCircle size={16} />
              ) : (
                <IconArrowsMaximize size={16} />
              )}
            </button>
            <button
              type="button"
              aria-label="Close app"
              onClick={closeWorkspaceApp}
              className={headerButton}
            >
              <IconX size={16} />
            </button>
          </div>
        </header>
      ) : null}
      {viewError?.key === key && (
        <div role="alert" className="p-4 text-sm">
          {viewError.message}
        </div>
      )}
      {current?.partition ? (
        <webview
          ref={guestRef}
          {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
          key={key}
          src={entry.url}
          partition={current.partition}
          webpreferences="sandbox=yes,contextIsolation=yes,nodeIntegration=no"
          className="min-h-0 w-full flex-1"
        />
      ) : (
        <div className="p-4 text-sm text-muted-foreground">
          {!environmentId ? "Desktop connection unavailable." : (current?.error ?? "Opening app…")}
        </div>
      )}
    </div>
  );
}

/**
 * One stable host keeps every opened guest mounted so switching, Settings, and
 * chat only toggle visibility. Inactive guests are absolutely stacked and
 * inert, and the header only renders on the selected app.
 */
export function WorkspaceAppHost({
  environmentId,
  getConfig,
  mode = "fullPage",
}: {
  environmentId: EnvironmentId | null;
  getConfig: (environmentId: EnvironmentId, profileId: string) => Promise<{ partition: string }>;
  mode?: WorkspaceAppMode;
}) {
  const apps = useWorkspaceAppCache();
  const activeEntry = useWorkspaceApp();
  const error = useWorkspaceAppError();
  const activeKey = activeEntry ? shellAppKey(activeEntry) : null;
  // Keep old guests in their original partitions until their close veto permits retirement.
  useEffect(() => {
    setWorkspaceAppEnvironment(environmentId);
  }, [environmentId]);
  useEffect(() => desktopNative()?.onWorkspaceAppClosed?.(forgetWorkspaceAppGuest), []);
  useEffect(() => {
    const subscribe = desktopNative()?.onAppMemoryPressure;
    if (typeof subscribe !== "function") return;
    return subscribe(() => {
      void evictHiddenWorkspaceApps();
    });
  }, []);
  if (!hasPerGuestClose())
    return activeEntry ? (
      <WorkspaceAppSurface
        entry={activeEntry}
        environmentId={environmentId}
        getConfig={getConfig}
        mode={mode}
      />
    ) : null;
  if (!apps.length) return null;
  return (
    <div className="relative h-full min-h-0 min-w-0">
      {error ? (
        <div
          role="alert"
          className="absolute inset-x-3 top-14 z-10 rounded-md border border-border bg-background p-3 text-sm shadow-sm"
        >
          {error}
        </div>
      ) : null}
      {apps.map((app) => {
        const key = shellAppKey(app.entry);
        const isActive =
          key === activeKey &&
          (app.environmentId === undefined || app.environmentId === environmentId);
        return (
          <div
            key={key}
            className={isActive ? "absolute inset-0" : "invisible absolute inset-0"}
            inert={!isActive}
            aria-hidden={!isActive}
          >
            <WorkspaceAppSurface
              entry={app.entry}
              environmentId={app.environmentId === undefined ? environmentId : app.environmentId}
              getConfig={getConfig}
              mode={mode}
              active={isActive}
            />
          </div>
        );
      })}
    </div>
  );
}

export function WorkspaceAppLayout({ children }: { children: ReactNode }) {
  return <div className="relative flex h-dvh min-h-0 min-w-0 flex-1">{children}</div>;
}
