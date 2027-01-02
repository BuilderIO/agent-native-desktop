import { publishAppSelection, publishHighlightedText } from "./appSelection";
import { registerAppCaptureTarget } from "./appCaptureTarget";
import type {
  WorkspaceAppTabClaimResult,
  WorkspaceAppTurnGrantResult,
} from "@t3tools/contracts/agentNativeApps";
import { isWorkspaceAppApprovalUrl } from "@t3tools/contracts/agentNativeApps";
import {
  matchWorkspaceAppLink,
  resolveWorkspaceAppPath,
  sameWorkspaceAppView,
  workspaceAppDestination,
  workspaceAppLocationMatches,
} from "@t3tools/contracts/workspaceAppPath";
import type {
  WorkspaceAppPaneInput,
  WorkspaceAppPaneResult,
} from "@t3tools/contracts/agentNativeApps";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { IconArrowLeft, IconLoader2, IconMessage, IconSettings, IconX } from "@tabler/icons-react";
import {
  Children,
  createContext,
  useContext,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type ReactElement,
  type CSSProperties,
} from "react";

import { AppMark } from "./AppIcon";
import {
  DISCARD_EDITORS_EVENT,
  FLUSH_EDITORS_EVENT,
  protectedEditors,
  reloadEditorFrame,
} from "./unsavedEditors";
import { appUserStyleAppliesTo, useAppUserStyle } from "./appUserStyles";
import { runAppIntentRoute, type AppRouteCall, type AppRouteRecord } from "./appIntentRoute";
import {
  appSessionProfileId,
  encodeAppProfileId,
  LABS_ORIGIN,
  LABS_WORKSPACE_ID,
  shellAppKey,
  workspaceRpcAppId,
  workspaceCatalogReadScript,
  type ShellAppEntry,
} from "./appProfile";
import {
  chatPaneWidth,
  chatPaneWidthKey,
  CHAT_PANE_DEFAULT_WIDTH,
  CHAT_PANE_MIN_WIDTH,
} from "./chatPaneWidth";
import { appPinKey, getPinnedAppKeys } from "./connectedWorkspaces";
import { FIRST_PAINT_SCRIPT } from "./firstPaint";
import {
  adoptGuestSurface,
  applyGuestSurface,
  cachedGuestSurface,
  type SurfaceGuest,
} from "./guestSurface";
import { ShellIcon } from "./icons";
import {
  classifyAppIntent,
  isAppsListRequest,
  isExplicitPaneNavigationRequest,
} from "./intentRouter";
import { layoutStorage, appPageKey, savedAppPage } from "./layoutPreferences";
import {
  workspaceAppEntries,
  workspaceAppEntryFor,
  workspaceAppLinkEntries,
  subscribeWorkspaceApps,
} from "./useWorkspaceAppEntries";
import {
  attachWorkspaceAppChatBridge,
  subscribeWorkspaceAppAssistantMentions,
  workspaceAppAssistantMentions,
  workspaceAppChatTarget,
} from "./workspaceAppChat";
import { mailShortcutInGuest, type MailShortcut, type MailShortcutAction } from "./mailShortcut";
import { workspaceAppContext, waitForWorkspaceAppContext } from "./workspaceAppContext";
import {
  appFocusBlock,
  cancelGuestFrameFocus,
  createChromeClickArm,
  hasPendingGuestFrameFocus,
  keepAppKeyboardFocus,
  requestGuestFrameFocus,
} from "./workspaceAppFocus.logic";
import {
  searchWorkspaceAppDecks,
  workspaceAppDecksQuery,
  workspaceAppInteract,
  workspaceAppNavigationUrl,
} from "./workspaceAppInteraction";
import { attachLivePaneView, type LivePaneSnapshot } from "./workspaceAppLiveView";
import {
  MAIL_PANE_FALLBACK,
  WORKSPACE_APP_LOAD_WAIT_MS,
  WORKSPACE_APP_RETRY_WAIT_MS,
  WORKSPACE_APP_SHOW_SETTLE_MS,
  WORKSPACE_APP_PARTIAL_NOTE,
  judgeWorkspaceAppRead,
  type PaneSettleDetails,
  type PaneSettleOutcome,
  workspaceAppContentRendered,
} from "./workspaceAppPaneRead";
import {
  revealWorkspaceAppObject,
  searchWorkspaceAppContent,
  workspaceAppObjectUrl,
} from "./workspaceAppReveal";
import {
  workspaceAppScreen,
  WORKSPACE_APP_SCREEN_LIMIT,
  WORKSPACE_APP_STALE_WRITE_NOTE,
} from "./workspaceAppScreen";
import { trackWorkspaceAppRequests, waitForWorkspaceAppScreen } from "./workspaceAppSettle";
import {
  classifyDispatchLoadFailure,
  DISPATCH_STARTER_SETUP_APPS,
  DISPATCH_STARTER_SETUP_IDS,
  dispatchStarterSetupScript,
  isDispatchStarterSetupId,
  normalizeDispatchStarterSetupReply,
  type DispatchStarterSetupChange,
  type DispatchStarterSetupFailure,
  type DispatchStarterSetupReply,
  type DispatchStarterSetupRequest,
} from "./workspaceAppStarterSetup";

import "./workspaceLayout.css";

import { useWorkspaceAppSurfaceVisibility } from "./workspaceAppSurfaceVisibility";
import { claimWorkspaceAppTab } from "./workspaceAppTabClaim";
import { TURN_GRANT_MINT, mintWorkspaceAppTurnGrant } from "./workspaceAppTurnGrant";
import {
  useWorkspaceAppUiCapability,
  workspaceAppCapabilitySettled,
} from "./workspaceAppUiCapability";
import { getWorkspaceAccount, workspaceAccountReadScript } from "./workspaceAccount";
import { syncHostedWorkspaces } from "./workspaceConnection";
const storageKey = "agent-native.workspace-app";
const workspaceAppCloseBlockedMessage = "The app could not be closed, so it remains open.";
const headerButton =
  "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-app-region:no-drag]";
/** A 28px icon button in the app pane header (Dispatch `.ib`). */
const paneButton =
  "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-icon transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand [-webkit-app-region:no-drag]";
const retryButton =
  "inline-flex h-8 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const WorkspaceAppTooltipContext = createContext<
  (label: string, control: ReactElement) => ReactNode
>((_label, control) => control);

/** The host's tooltip, for shell controls rendered outside the app pane (the chat header's reopen button). */
export function useWorkspaceAppTooltip() {
  return useContext(WorkspaceAppTooltipContext);
}

export function WorkspaceAppTooltipProvider({
  render,
  children,
}: {
  render: (label: string, control: ReactElement) => ReactNode;
  children: ReactNode;
}) {
  return <WorkspaceAppTooltipContext value={render}>{children}</WorkspaceAppTooltipContext>;
}

/** Base limit for the least-recently-used guest cache. */
export const APP_CACHE_LIMIT = 6;
const PINNED_PRELOAD_LIMIT = 8;
const PRELOAD_DELAY_MS = 1500;

/** How many times to re-read the guest's canvas colour after readiness, and how far apart: a guest may repaint its
 * own theme after it reports ready, and a stale adoption leaves the frame on the wrong colour. */
const SURFACE_REFRESH_ATTEMPTS = 6;
const SURFACE_REFRESH_MS = 600;

/**
 * A guest that reports dom-ready but never paints stays behind the overlay until
 * this deadline, then gets a visible Retry instead of a blank pane forever.
 */
export const FIRST_PAINT_TIMEOUT_MS = 15_000;

export { FIRST_PAINT_SCRIPT };

export type FirstPaintStatus = "painted" | "unsupported" | "timeout" | "error" | "stale";

export interface FirstPaintGuest {
  executeJavaScript?: (code: string, userGesture?: boolean) => Promise<unknown>;
}

/**
 * Resolve whether the current document actually painted. `isCurrent` is the
 * fence: a retried, navigated, or unmounted guest makes the result stale so a
 * late paint or rejection can never clear the next attempt's error or guest.
 */
export async function probeGuestFirstPaint(
  guest: FirstPaintGuest,
  options: { timeoutMs?: number; isCurrent: () => boolean },
): Promise<FirstPaintStatus> {
  if (!options.isCurrent()) return "stale";
  const executeJavaScript = guest.executeJavaScript;
  // No executeJavaScript means no honest way to observe paint; never fall back
  // to DOM readiness or the src attribute.
  if (typeof executeJavaScript !== "function") return "unsupported";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<FirstPaintStatus>((resolve) => {
    timer = setTimeout(() => resolve("timeout"), options.timeoutMs ?? FIRST_PAINT_TIMEOUT_MS);
  });
  const probe = (async (): Promise<FirstPaintStatus> => {
    try {
      return (await executeJavaScript.call(guest, FIRST_PAINT_SCRIPT, false)) === true
        ? "painted"
        : "unsupported";
    } catch {
      return "error";
    }
  })();
  const status = await Promise.race([probe, timeout]);
  if (timer !== undefined) clearTimeout(timer);
  if (!options.isCurrent()) return "stale";
  return status;
}

export interface CachedWorkspaceApp {
  readonly entry: ShellAppEntry;
  readonly environmentId?: EnvironmentId | null;
  readonly prewarmed?: true;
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

/** Draws the app pane header's More menu; `className` is the header's icon-button look for its trigger. */
export type WorkspaceAppHeaderMenu = (
  entry: ShellAppEntry,
  pane: { readonly mode: WorkspaceAppMode; readonly className: string },
) => ReactNode;

interface DesktopNativeBridge {
  closeWorkspaceApps?: () => Promise<boolean>;
  closeWorkspaceApp?: (guestId: number) => Promise<boolean>;
  awaitWorkspaceAppFirstPaint?: (guestId: number) => Promise<boolean>;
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
// A native settings request, fenced by the selection generation it was armed at.
let settingsRequest: {
  readonly appId: string;
  readonly generation: number;
  readonly token: number;
} | null = null;
let settingsRequestToken = 0;
/**
 * Every selection change (open, close, environment switch) invalidates any armed settings
 * request before it can be consumed, so an old native request can never revive a panel in a
 * newer context.
 */
const nextSelectionRequest = () => {
  if (getPinnedAppKeys().length === 0) cancelAppPreload?.();
  settingsRequest = null;
  return ++selectionRequest;
};
function lookup(key: string | null) {
  return workspaceAppLinkEntries().find((entry) => shellAppKey(entry) === key) ?? null;
}
const RELOAD_MARKER_KEY = "agent-native.workspace-app.window";
/**
 * Agent-Native: a relaunch opens on Home, like mobile; only a reload of the same window
 * brings the open app back. sessionStorage lives as long as the window, so it tells the two apart.
 */
function isWindowReload(): boolean {
  const session = typeof window === "undefined" ? undefined : window.sessionStorage;
  if (!session) return false;
  const reloaded = session.getItem(RELOAD_MARKER_KEY) !== null;
  session.setItem(RELOAD_MARKER_KEY, "1");
  return reloaded;
}
let pendingRestoredSelectionKey = (() => {
  try {
    return isWindowReload() ? layoutStorage.getItem(storageKey) : null;
  } catch (cause) {
    throw new Error("Unable to read saved workspace app selection", { cause });
  }
})();
let selected = lookup(pendingRestoredSelectionKey);
if (selected) pendingRestoredSelectionKey = null;
// Whether the chat sits beside an app is ONE sticky choice shared by every app (Steve 11/4):
// switching apps never changes it, and it survives a restart.
const APP_MODE_STORAGE_KEY = "agent-native:workspace-app-mode";
/** The host decides which thread the app pane's chat button shows; the shell only reports the app. */
let openAppChatHandler: ((appKey: string) => void) | null = null;
export function setOpenAppChatHandler(handler: ((appKey: string) => void) | null) {
  openAppChatHandler = handler;
}

const storedAppMode = (): WorkspaceAppMode | null => {
  try {
    const saved = layoutStorage.getItem(APP_MODE_STORAGE_KEY);
    return saved === "panel" || saved === "fullPage" ? saved : null;
  } catch {
    return null;
  }
};
let appMode: WorkspaceAppMode = storedAppMode() ?? "panel";

export function applyWorkspaceAppMode(mode: WorkspaceAppMode) {
  if (appMode === mode) return;
  appMode = mode;
  notify();
}

export function setWorkspaceAppMode(mode: WorkspaceAppMode) {
  try {
    layoutStorage.setItem(APP_MODE_STORAGE_KEY, mode);
  } catch {
    // Unavailable storage must not prevent changing the layout.
  }
  applyWorkspaceAppMode(mode);
}

export function effectiveWorkspaceAppMode(): WorkspaceAppMode {
  return appMode;
}

export function currentWorkspaceAppMode(): WorkspaceAppMode {
  return appMode;
}
export function useWorkspaceAppMode() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    effectiveWorkspaceAppMode,
    () => "panel" as const,
  );
}
// Least-recently-used first. Only the per-guest bridge mode fills this; the
// legacy bridge closes its guests on every switch.
let cachedApps: CachedWorkspaceApp[] =
  selected && hasPerGuestClose() ? touchCachedApp([], selected, 0) : [];
let cacheEnvironment: EnvironmentId | null = null;
const retiringApps = new Map<string, Promise<boolean>>();
let cacheClock = 0;
const APP_RECENCY_KEY = "agent-native:recent-workspace-apps:v1";

function recentAppKeys(): string[] {
  try {
    const value: unknown = JSON.parse(layoutStorage.getItem(APP_RECENCY_KEY) ?? "[]");
    return Array.isArray(value)
      ? value.filter((key): key is string => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}

function rememberRecentWorkspaceApp(entry: ShellAppEntry) {
  const key = shellAppKey(entry);
  try {
    layoutStorage.setItem(
      APP_RECENCY_KEY,
      JSON.stringify([key, ...recentAppKeys().filter((other) => other !== key)].slice(0, 50)),
    );
  } catch {}
}

function recentWorkspaceApps(entries: readonly ShellAppEntry[]) {
  const catalog = new Map(entries.map((entry) => [shellAppKey(entry), entry]));
  return recentAppKeys()
    .flatMap((key) => {
      const entry = catalog.get(key);
      return entry ? [entry] : [];
    })
    .slice(0, 6);
}

function pinnedWorkspaceApps(entries: readonly ShellAppEntry[]) {
  const pins = getPinnedAppKeys();
  if (pins.length === 0) return [];
  const catalog = new Map(entries.map((entry) => [appPinKey(entry), entry]));
  return pins
    .flatMap((pin) => {
      const entry = catalog.get(pin);
      return entry ? [entry] : [];
    })
    .slice(0, PINNED_PRELOAD_LIMIT);
}

function workspaceAppCacheLimit(pinnedCount: number) {
  // Leave room for the shown and incoming guests during a switch between unpinned apps.
  return Math.max(APP_CACHE_LIMIT, pinnedCount + 2);
}

let cancelAppPreload: (() => void) | null = null;

export function startWorkspaceAppPreload(): () => void {
  cancelAppPreload?.();
  if (!hasPerGuestClose() || typeof document === "undefined" || !window.requestIdleCallback)
    return () => {};
  const environment = cacheEnvironment;
  const entries = workspaceAppEntries();
  const queue = recentWorkspaceApps(entries);
  const isPinnedRun = getPinnedAppKeys().length > 0;
  let timer: number | undefined;
  let idle: number | undefined;
  let stopped = false;
  const stop = () => {
    stopped = true;
    window.clearTimeout(timer);
    if (idle !== undefined) window.cancelIdleCallback(idle);
    window.removeEventListener("pointerdown", stop, true);
    window.removeEventListener("keydown", stop, true);
    window.removeEventListener("load", schedule);
    document.removeEventListener("visibilitychange", schedule);
    if (cancelAppPreload === stop) cancelAppPreload = null;
  };
  const schedule = () => {
    if (stopped || timer !== undefined || idle !== undefined) return;
    if (!isPinnedRun && (!queue.length || cachedApps.length >= APP_CACHE_LIMIT)) {
      stop();
      return;
    }
    if (document.readyState !== "complete" || document.visibilityState !== "visible") return;
    timer = window.setTimeout(() => {
      timer = undefined;
      idle = window.requestIdleCallback(() => {
        idle = undefined;
        if (stopped || environment !== cacheEnvironment) {
          stop();
          return;
        }
        if (document.visibilityState !== "visible") return;
        if (isPinnedRun) {
          const pins = pinnedWorkspaceApps(workspaceAppEntries());
          const existing = new Set(cachedApps.map((app) => shellAppKey(app.entry)));
          const warm = pins
            .filter(
              (entry) => !existing.has(shellAppKey(entry)) && !retiringApps.has(shellAppKey(entry)),
            )
            .slice(0, Math.max(0, workspaceAppCacheLimit(pins.length) - cachedApps.length))
            .map((entry): CachedWorkspaceApp => ({
              entry,
              environmentId: environment,
              guestId: null,
              lastUsed: 0,
              prewarmed: true,
            }));
          if (warm.length > 0) {
            cachedApps = [...warm, ...cachedApps];
            notify();
          }
          stop();
          return;
        }
        const next = queue.shift();
        // The live entry, so a deployment chosen after the queue was built is used.
        const entry = next && lookup(shellAppKey(next));
        if (
          next &&
          entry &&
          cachedApps.length < APP_CACHE_LIMIT &&
          !cachedApps.some((app) => shellAppKey(app.entry) === shellAppKey(entry)) &&
          !retiringApps.has(shellAppKey(entry))
        ) {
          cachedApps = [
            { entry, environmentId: environment, guestId: null, lastUsed: 0 },
            ...cachedApps,
          ];
          notify();
        }
        schedule();
      });
    }, PRELOAD_DELAY_MS);
  };
  cancelAppPreload = stop;
  if (!isPinnedRun) {
    window.addEventListener("pointerdown", stop, true);
    window.addEventListener("keydown", stop, true);
  }
  window.addEventListener("load", schedule);
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return stop;
}
let cacheError: string | null = null;
let cacheErrorSource: string | undefined;
function setCacheError(message: string | null, source?: string) {
  // A different request can report the same text, including after a guest reload.
  cacheErrorSource = message === null ? undefined : source;
  if (cacheError === message) return;
  cacheError = message;
  notify();
}
// The banner for a pane read that found nothing to show. Unlike other errors it describes a
// page that may still be loading, so it clears itself once the guest renders content.
let paneReadError: string | null = null;
function reportPaneReadError(message: string) {
  paneReadError = message;
  setCacheError(message);
}
export function clearWorkspaceAppPaneError(): void {
  const message = paneReadError;
  paneReadError = null;
  if (message !== null && cacheError === message) setCacheError(null);
}
type PaneErrorGuest = {
  executeJavaScript?: (code: string) => Promise<unknown>;
};
/** Clears the pane-read banner when the guest now shows real content. */
export async function clearWorkspaceAppPaneErrorIfRendered(
  guest: PaneErrorGuest,
  baseUrl: string,
): Promise<void> {
  const message = paneReadError;
  if (message === null || !guest.executeJavaScript) return;
  try {
    const current = (await guest.executeJavaScript(
      `(${workspaceAppScreen.toString()})(${JSON.stringify(baseUrl)}, ${WORKSPACE_APP_SCREEN_LIMIT})`,
    )) as ReturnType<typeof workspaceAppScreen>;
    if (paneReadError === message && workspaceAppContentRendered(current))
      clearWorkspaceAppPaneError();
  } catch {
    // The guest is gone or not attached yet; the next load event checks again.
  }
}
/** Event-driven: resolves the banner when the page that missed its read finishes rendering. */
function clearPaneErrorWhenRendered(guest: PaneErrorGuest, baseUrl: string) {
  if (!guest.executeJavaScript) return;
  void guest
    .executeJavaScript(
      `(${waitForWorkspaceAppScreen.toString()})(() => (${workspaceAppScreen.toString()})(${JSON.stringify(baseUrl)}, ${WORKSPACE_APP_SCREEN_LIMIT}), undefined, 30000)`,
    )
    .then(() => clearWorkspaceAppPaneErrorIfRendered(guest, baseUrl))
    .catch(() => {});
}
function setSelected(entry: ShellAppEntry | null, persistSelection = true) {
  const changed = selected !== entry;
  // An explicit clear must always delete the saved key, even when an unexpected
  // native guest teardown already cleared the live selection. A repeated
  // non-null select of the same entry stays write-free.
  if (persistSelection && (changed || entry === null)) {
    try {
      if (entry) layoutStorage.setItem(storageKey, shellAppKey(entry));
      else layoutStorage.removeItem(storageKey);
    } catch (cause) {
      throw new Error("Unable to save workspace app selection", { cause });
    }
  }
  if (!changed) return;
  selected = entry;
  notify();
}
let selectionRequest = 0;

/** Record the live guest id for an opened app so close and eviction can veto it. */
export function registerWorkspaceAppGuest(entry: ShellAppEntry, guestId: number) {
  const key = shellAppKey(entry);
  const current = cachedApps.find((app) => shellAppKey(app.entry) === key);
  if (!current) return;
  if (current.guestId !== guestId)
    cachedApps = cachedApps.map((app) =>
      shellAppKey(app.entry) === key ? { ...app, guestId } : app,
    );
  notify();
}

export function forgetWorkspaceAppGuest(guestId: number) {
  const removed = cachedApps.filter((app) => app.guestId === guestId);
  if (!removed.length) return;
  cachedApps = cachedApps.filter((app) => app.guestId !== guestId);
  // The guest is gone, but the selection is user intent that must survive an
  // unexpected teardown (app quit); only an explicit close clears the saved key.
  if (selected && removed.some((app) => shellAppKey(app.entry) === shellAppKey(selected!)))
    setSelected(null, false);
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

// A guest that vetoes close must stay mounted.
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
  if (cacheEnvironment !== environmentId) {
    cancelAppPreload?.();
    nextSelectionRequest();
  }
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
  const pins = pinnedWorkspaceApps(workspaceAppEntries());
  const limit = workspaceAppCacheLimit(pins.length);
  const preferred = new Set([...protectedKeys, ...pins.map(shellAppKey)]);
  for (;;) {
    const victim =
      nextCacheEviction(cachedApps, preferred, limit) ??
      nextCacheEviction(cachedApps, protectedKeys, limit);
    if (!victim) return true;
    if (request !== selectionRequest) return false;
    if (!(await retireApp(victim))) {
      if (request !== selectionRequest) return false;
      setCacheError(workspaceAppCloseBlockedMessage);
      return false;
    }
    if (request !== selectionRequest) return false;
  }
}

/**
 * Opaque proof that one open committed, carrying the selection generation it committed at. The
 * generation is the open's own origin, never a later read, so intent can never be relabelled.
 */
export interface WorkspaceAppSelectionReceipt {
  readonly appId: string;
  readonly generation: number;
}

/**
 * Settle the layout for an open. Only a control where the person chooses a layout (the pane's
 * Open/Hide chat button, the chat toggle shortcut) may persist one; every other open, and any
 * program, passes `persist: false` so switching apps keeps the chat state the person left.
 */
export function applyWorkspaceAppLayout(
  mode: WorkspaceAppMode,
  options?: { persist?: boolean },
): void {
  if (options?.persist === false) applyWorkspaceAppMode(mode);
  else setWorkspaceAppMode(mode);
}

/** The receipt when this call committed the selection, null when something superseded it. */
export async function openWorkspaceApp(
  entry: ShellAppEntry,
  mode?: WorkspaceAppMode,
  options?: { persist?: boolean; persistSelection?: boolean; canCommit?: () => boolean },
): Promise<WorkspaceAppSelectionReceipt | null> {
  // An app shortcut or an app-pane switch must not change whether the chat is open, so the sticky
  // layout wins unless the caller names one explicitly.
  mode ??= appMode;
  const canCommit = () => options?.canCommit?.() !== false;
  if (!canCommit()) return null;
  pendingRestoredSelectionKey = null;
  const validated = lookup(shellAppKey(entry));
  if (!validated) throw new Error("Workspace app is not in the allowed catalog");
  if (hasPerGuestClose()) {
    const request = nextSelectionRequest();
    setCacheError(null);
    applyWorkspaceAppLayout(mode, options);
    const key = shellAppKey(validated);
    const pending = retiringApps.get(key);
    if (pending) await pending;
    if (request !== selectionRequest || !canCommit()) return null;
    const previous = cachedApps.find((app) => shellAppKey(app.entry) === key);
    if (previous?.environmentId !== undefined && previous.environmentId !== cacheEnvironment) {
      if (!(await retireApp(previous)) || request !== selectionRequest || !canCommit()) {
        setCacheError("This app is still open in another desktop connection.");
        return null;
      }
    }
    if (cachedApps.some((app) => shellAppKey(app.entry) === key)) {
      // A guest whose renderer crashed shows a dead pane; reload it instead of reusing it.
      const retained = crashedByApp.get(key);
      if (retained && crashedGuests.has(retained)) guestReloaders.get(retained)?.();
      // A retained guest is already mounted: select it synchronously and paint.
      cachedApps = touchCachedApp(cachedApps, validated, ++cacheClock);
      rememberRecentWorkspaceApp(validated);
      setSelected(validated, options?.persistSelection);
      notify();
      return { appId: validated.appId, generation: request };
    }
    const protectedKeys = new Set([key]);
    if (selected) protectedKeys.add(shellAppKey(selected));
    if (!(await makeRoom(protectedKeys, request)) || request !== selectionRequest || !canCommit())
      return null;
    cachedApps = touchCachedApp(cachedApps, validated, ++cacheClock).map((app) =>
      shellAppKey(app.entry) === key && cacheEnvironment !== null
        ? { ...app, environmentId: cacheEnvironment }
        : app,
    );
    rememberRecentWorkspaceApp(validated);
    setSelected(validated, options?.persistSelection);
    notify();
    return { appId: validated.appId, generation: request };
  }
  const request = nextSelectionRequest();
  if (selected && shellAppKey(selected) !== shellAppKey(validated)) {
    if (!(await allowLegacyAppClose()) || request !== selectionRequest || !canCommit()) return null;
  }
  applyWorkspaceAppLayout(mode, options);
  rememberRecentWorkspaceApp(validated);
  setSelected(validated, options?.persistSelection);
  return { appId: validated.appId, generation: request };
}

/**
 * A request is armed only for the open that committed it. The receipt carries the generation
 * that open committed at, so an open that a later selection superseded is refused rather than
 * relabelled with whatever generation is current when the arming happens.
 */
export function workspaceAppSettingsRequestFor(
  committed: WorkspaceAppSelectionReceipt,
  currentGeneration: number,
): WorkspaceAppSelectionReceipt | null {
  return committed.generation === currentGeneration ? committed : null;
}

/** Reveal the chat pane beside the open app. A new thread needs a visible composer, so a
 * full-width app switches to the split layout instead of leaving the chat hidden. */
export function revealWorkspaceAppChat(): boolean {
  if (!selected || appMode !== "fullPage") return false;
  // A reveal is the shell reacting to a launch or navigation path, not the person choosing a layout: change this launch
  // only, and let the saved choice decide what the next launch opens with (Steve 11-10 chat-column bug).
  applyWorkspaceAppMode("panel");
  return true;
}

type WorkspaceAppGuest = HTMLElement & {
  getURL?: () => string;
  getTitle?: () => string;
  loadURL?: (url: string) => Promise<void> | void;
  executeJavaScript?: (code: string) => Promise<unknown>;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  goBack?: () => void;
  goForward?: () => void;
  insertCSS?: (css: string) => Promise<string>;
  removeInsertedCSS?: (key: string) => Promise<void>;
};

function guestFor(entry: ShellAppEntry | null): WorkspaceAppGuest | null {
  if (!entry || typeof document === "undefined") return null;
  for (const pane of document.querySelectorAll<HTMLElement>("[data-workspace-app]")) {
    if (
      pane.dataset.workspaceApp === shellAppKey(entry) &&
      (pane.dataset.workspaceAppEnvironment ?? null) === cacheEnvironment
    )
      return pane.querySelector("webview");
  }
  return null;
}

export async function workspaceMailShortcut(
  entry: ShellAppEntry,
  action: MailShortcutAction,
  expected?: string,
): Promise<MailShortcut | null> {
  const base = URL.parse(entry.url);
  if (
    entry.source !== "workspace-app" ||
    entry.catalogId !== "mail-2" ||
    entry.appId !== "mail" ||
    !base ||
    (base.origin !== LABS_ORIGIN &&
      !(base.protocol === "http:" && base.hostname === "127.0.0.1")) ||
    !/^\/mail-2\/?$/.test(base.pathname)
  )
    return null;
  const guest = guestFor(entry);
  if (!guest?.executeJavaScript || !guest.getURL || guest.closest('[aria-hidden="true"], [inert]'))
    return null;
  const url = URL.parse(guest.getURL());
  if (url?.origin !== base.origin || !/^\/mail-2(?:\/|$)/.test(url.pathname)) return null;
  const environment =
    guest.closest<HTMLElement>("[data-workspace-app]")?.dataset.workspaceAppEnvironment;
  const workspace = JSON.stringify([environment, shellAppKey(entry), entry.profileId]);
  const args = JSON.stringify([base.origin, workspace, action, expected]);
  const result = await guest.executeJavaScript(`(${mailShortcutInGuest.toString()})(...${args})`);
  if (
    guest !== guestFor(entry) ||
    !result ||
    typeof result !== "object" ||
    !("scope" in result) ||
    typeof result.scope !== "string" ||
    !/^[a-f0-9]{64}$/.test(result.scope) ||
    !("saved" in result) ||
    typeof result.saved !== "boolean"
  )
    return null;
  return { scope: result.scope, saved: result.saved };
}

const selectedGuest = () => guestFor(selected);

/** Each pane's own Retry, so a reload also clears a load error the pane is showing. */
const guestReloaders = new WeakMap<Element, () => void>();

/** Guests whose current document failed to load or returned HTTP >= 500; in-place pushState cannot recover them. */
const brokenGuests = new WeakSet<Element>();

/** Guests whose renderer process is gone and has not been reloaded since. Never ask these to run script. */
const crashedGuests = new WeakSet<Element>();
const crashedByApp = new Map<string, Element>();

/** A second crash this soon after a recovery is a loop, so the pane shows Retry instead of reloading again. */
const CRASH_RELOAD_COOLDOWN_MS = 10_000;

async function reloadWorkspaceAppGuest(guest: WorkspaceAppGuest, href: string): Promise<void> {
  brokenGuests.delete(guest);
  crashedGuests.delete(guest);
  if (typeof guest.loadURL === "function") {
    await guest.loadURL(href);
    return;
  }
  guest.setAttribute("src", href);
}

/**
 * Reload only the app page that has the keyboard: the focused app webview, else (composer or other shell
 * chrome focused) the open app. Returns false when no app is open, so nothing else is reloaded.
 */
export function reloadWorkspaceApp(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  const focusedGuest =
    active instanceof HTMLElement &&
    active.tagName.toLowerCase() === "webview" &&
    active.closest("[data-workspace-app]:not([inert])") !== null
      ? (active as WorkspaceAppGuest)
      : null;
  const guest = focusedGuest ?? selectedGuest();
  if (!guest) return reloadLauncherFrame();
  const reload = () => {
    const reloadPane = guestReloaders.get(guest);
    if (reloadPane) reloadPane();
    else (guest as HTMLElement & { reload?: () => void }).reload?.();
  };
  const name = selected?.displayName ?? "this app";
  const refocus = () => {
    // A guest chord leaves native focus on the shell; the focus keeper returns it on dom-ready.
    if (focusedGuest || appFocusBlock(document) === null) guest.focus();
  };
  if (typeof guest.executeJavaScript !== "function") {
    reload();
    refocus();
    return true;
  }
  /* webContents.reload() skips beforeunload, so ask the page itself whether it would block leaving. */
  void guest
    .executeJavaScript(UNSAVED_CHANGES_PROBE)
    .then((blocked) => blocked === true)
    .catch(() => false)
    .then((blocked) => {
      if (blocked && !window.confirm(`Reload ${name}? You have unsaved changes that will be lost.`))
        return;
      reload();
    })
    .finally(refocus);
  return true;
}

/**
 * Chrome-style Back/Forward for the open app page: the focused app webview, else the selected one.
 * Only fall back to shell history when no app is selected. A new guest may still be mounting.
 */
export function navigateWorkspaceAppHistory(direction: "back" | "forward"): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  const focusedGuest =
    active instanceof HTMLElement &&
    active.tagName.toLowerCase() === "webview" &&
    active.closest("[data-workspace-app]:not([inert])") !== null
      ? (active as WorkspaceAppGuest)
      : null;
  const guest = focusedGuest ?? selectedGuest();
  if (!guest) return selected !== null;
  try {
    if (direction === "back") {
      if (guest.canGoBack?.()) guest.goBack?.();
    } else if (guest.canGoForward?.()) guest.goForward?.();
  } catch {
    // A guest that is still attaching has no history to move through yet.
  }
  return true;
}

export interface WorkspaceAppHistoryState {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
}
const NO_APP_HISTORY: WorkspaceAppHistoryState = { canGoBack: false, canGoForward: false };
const GUEST_HISTORY_EVENTS = [
  "dom-ready",
  "did-navigate",
  "did-navigate-in-page",
  "did-frame-finish-load",
];

function readGuestHistory(guest: WorkspaceAppGuest | null): WorkspaceAppHistoryState {
  try {
    return {
      canGoBack: guest?.canGoBack?.() === true,
      canGoForward: guest?.canGoForward?.() === true,
    };
  } catch {
    // Before dom-ready the webview refuses to answer.
    return NO_APP_HISTORY;
  }
}

/** Whether the app's page can step back or forward, kept current from the webview's navigation events. */
export function useWorkspaceAppHistory(entry: ShellAppEntry): WorkspaceAppHistoryState {
  const guest = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => guestFor(entry),
    () => null,
  );
  const [state, setState] = useState(NO_APP_HISTORY);
  useEffect(() => {
    const update = () =>
      setState((previous) => {
        const next = readGuestHistory(guest);
        return previous.canGoBack === next.canGoBack && previous.canGoForward === next.canGoForward
          ? previous
          : next;
      });
    update();
    if (!guest) return;
    for (const name of GUEST_HISTORY_EVENTS) guest.addEventListener(name, update);
    return () => {
      for (const name of GUEST_HISTORY_EVENTS) guest.removeEventListener(name, update);
    };
  }, [guest]);
  return state;
}

function openLauncherFrame(): HTMLIFrameElement | undefined {
  return Array.from(
    document.querySelectorAll<HTMLIFrameElement>("iframe[data-launcher-app-frame]:not([inert])"),
  ).find(
    (candidate) =>
      candidate.closest("[inert]") == null && candidate.checkVisibility({ opacityProperty: true }),
  );
}

const FLUSH_TIMEOUT_MS = 1_000;

/**
 * Resolves true once the frame confirmed its unsaved flag, false on a failed or late reply. Asks no
 * other editor: a slow one would leave time to edit this one after its answer.
 */
function flushLauncherEditor(frame: HTMLIFrameElement): Promise<boolean> {
  const pending: Promise<boolean>[] = [];
  window.dispatchEvent(new CustomEvent(FLUSH_EDITORS_EVENT, { detail: { pending, frame } }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    Promise.all(pending).then(
      (replies) => replies.every(Boolean),
      () => false,
    ),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), FLUSH_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Launcher editors render in iframes, not webviews; the open one reloads the same way, behind the
 * same unsaved-changes prompt. Same-origin pages answer beforeunload for themselves; isolated-origin
 * editors are flushed first and judged like Quit, so a missing or stale reply still asks.
 */
let reloadingFrame: HTMLIFrameElement | null = null;

function reloadLauncherFrame(): boolean {
  const frame = openLauncherFrame();
  if (!frame) return false;
  // A second press while this frame is still being asked shows no second prompt.
  if (reloadingFrame === frame) return true;
  const src = frame.src;
  let leaving = false;
  try {
    const event = new Event("beforeunload", { cancelable: true });
    frame.contentWindow?.dispatchEvent(event);
    leaving = event.defaultPrevented;
  } catch {
    /* cross-origin: the flush below answers for it */
  }
  requestGuestFrameFocus(frame, { waitForLoad: true });
  reloadingFrame = frame;
  void flushLauncherEditor(frame).then(async (synced) => {
    reloadingFrame = null;
    // Another frame, or another edition of this one, is open now: reload nothing rather than the wrong page.
    const replaced = () => openLauncherFrame() !== frame || frame.src !== src;
    if (replaced()) {
      cancelGuestFrameFocus(frame);
      return;
    }
    const report = {
      id: frame.dataset.editorId ?? "",
      title: frame.title,
      unsaved: frame.dataset.unsavedChanges ?? null,
    };
    const found = protectedEditors({ synced, frames: [report] }) ?? [];
    const known = leaving || found.some((editor) => editor.known);
    const name = frame.title || "this app";
    if (known || found.length > 0) {
      const wantsFocus = hasPendingGuestFrameFocus(frame);
      if (
        !window.confirm(
          known
            ? `Reload ${name}? You have unsaved changes that will be lost.`
            : `Reload ${name}? It may have unsaved changes that will be lost.`,
        )
      ) {
        cancelGuestFrameFocus(frame);
        return;
      }
      // The native confirm prompt blurs the window; keep the wish only if it was still live before asking.
      if (wantsFocus) requestGuestFrameFocus(frame, { waitForLoad: true });
      if (known) {
        const pending: Promise<void>[] = [];
        const detail = { discard: true, pending, frame };
        window.dispatchEvent(new CustomEvent(DISCARD_EDITORS_EVENT, { detail }));
        await Promise.all(pending);
        if (replaced()) {
          cancelGuestFrameFocus(frame);
          return;
        }
      }
    }
    reloadEditorFrame(frame);
  });
  return true;
}

const UNSAVED_CHANGES_PROBE = `(() => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
})()`;

/**
 * The header chat button's choice, for a shortcut: dock that app's chat beside it, or give the app
 * the full width back. Returns the layout it switched to, null when no app is open.
 */
export function toggleWorkspaceAppChat(): WorkspaceAppMode | null {
  if (!selected) return null;
  if (appMode === "fullPage") {
    openAppChatHandler?.(shellAppKey(selected));
    setWorkspaceAppMode("panel");
    return "panel";
  }
  setWorkspaceAppMode("fullPage");
  selectedGuest()?.focus();
  return "fullPage";
}

/** What the person has open in the selected app, so a chat message can say what "this" means. */
export interface WorkspaceAppView {
  /** Matches selectedWorkspaceAppKey(), so a caller can tell a stale read from the open app. */
  readonly appKey: string;
  readonly appId: string;
  readonly displayName: string;
  readonly url: string;
  readonly title: string;
  /** Highlighted text, else the item the app marks as selected or current. Empty when neither exists. */
  readonly selection: string;
  readonly liveState?: string;
  readonly tabId?: string;
}

const liveWorkspaceViews = new WeakMap<HTMLElement, Omit<LivePaneSnapshot, "highlight">>();
const VIEW_SELECTION_LIMIT = 2000;
// List-based apps mark their current row independently of a highlighted text range.
const VIEW_SELECTION_SCRIPT = `(() => {
  const clean = (value) => String(value || "").replace(/\\s+/g, " ").trim();
  const marked = document.querySelector('[data-mail-thread-id][data-highlighted="true"]') || document.querySelector(
    '[aria-selected="true"], [data-selected="true"], [data-state="selected"], [aria-current="page"]'
  );
  return clean(marked && (["data-mail-thread-id", "data-thread-id", "data-event-id"].map(attr => marked.hasAttribute(attr) ? attr + "=" + marked.getAttribute(attr) : "").filter(Boolean).join(" ") + " " + marked.innerText)).slice(0, ${VIEW_SELECTION_LIMIT});
})()`;

function belongsToDeployment(entry: ShellAppEntry, url: string) {
  if (!/^https?:\/\//.test(url)) return false;
  try {
    resolveWorkspaceAppPath(entry.url, url);
    return true;
  } catch {
    return false;
  }
}

/** The open app and its page, without asking the page anything. Null when no app is open or attached. */
export function peekWorkspaceAppView(): WorkspaceAppView | null {
  const entry = selected;
  const guest = selectedGuest();
  if (!entry || !guest?.getURL) return null;
  try {
    const url = guest.getURL();
    if (!belongsToDeployment(entry, url)) return null;
    const live = liveWorkspaceViews.get(guest);
    return {
      appKey: shellAppKey(entry),
      appId: workspaceRpcAppId(entry),
      displayName: entry.displayName,
      url,
      title: guest.getTitle?.() ?? "",
      selection: "",
      ...(live?.url === url ? live : {}),
    };
  } catch {
    // A guest that is still attaching has no address to report yet.
    return null;
  }
}

const guestReadyListeners = new Set<(entry: ShellAppEntry) => void>();

/** Called each time an app page finishes loading in a pane. */
export function onWorkspaceAppGuestReady(listener: (entry: ShellAppEntry) => void): () => void {
  guestReadyListeners.add(listener);
  return () => guestReadyListeners.delete(listener);
}

const DISPATCH_CATALOG_PATH =
  "/dispatch/_agent-native/actions/list-workspace-apps?includeAgentCards=false&audience=all";

/**
 * Dispatch's installed-app list for the person signed in to `entry`'s pane. The read runs inside the
 * app's own page so Dispatch sees that session; null when the pane cannot answer or is signed out.
 */
export async function readDispatchCatalog(entry: ShellAppEntry): Promise<unknown> {
  const guest = guestFor(entry);
  if (!guest?.getURL || !guest.executeJavaScript) return null;
  if (new URL(guest.getURL()).origin !== new URL(entry.url).origin) return null;
  const catalog = await guest.executeJavaScript(
    workspaceCatalogReadScript(DISPATCH_CATALOG_PATH, new URL(entry.url).origin === LABS_ORIGIN),
  );
  return guestFor(entry) === guest ? catalog : null;
}

/**
 * Reads an opaque account fingerprint (or explicit signed-out) from the signed-in pane without
 * exposing email or cookies. Returns undefined when unreachable so offline reopen stays intact.
 */
export async function readWorkspaceAccount(
  entry: ShellAppEntry,
): Promise<string | null | undefined> {
  const guest = guestFor(entry);
  if (!guest?.getURL || !guest.executeJavaScript) return undefined;
  if (new URL(guest.getURL()).origin !== new URL(entry.url).origin) return undefined;
  const result = (await guest.executeJavaScript(workspaceAccountReadScript())) as {
    readonly status?: unknown;
    readonly account?: unknown;
  } | null;
  if (guestFor(entry) !== guest || !result || typeof result !== "object") return undefined;
  if (result.status === "signed-out") return null;
  if (result.status === "signed-in" && typeof result.account === "string") return result.account;
  return undefined;
}

const DISPATCH_STARTER_SETUP_URL = `${LABS_ORIGIN}/dispatch`;
const DISPATCH_STARTER_SETUP_LOAD_MS = 8000;

async function withDispatchStarterSetupGuest(
  environmentId: EnvironmentId,
  run: (guest: WorkspaceAppGuest) => Promise<DispatchStarterSetupReply>,
): Promise<DispatchStarterSetupReply> {
  const preview = (globalThis as typeof globalThis & { desktopBridge?: DesktopBridge })
    .desktopBridge?.preview;
  if (!preview || typeof document === "undefined") {
    return { status: "unavailable", failure: { code: "session-unavailable" } };
  }
  const entry = workspaceAppLinkEntries().find(
    (app) =>
      app.workspaceId === LABS_WORKSPACE_ID &&
      app.catalogId === "dispatch" &&
      app.url === DISPATCH_STARTER_SETUP_URL,
  );
  const existing = entry && guestFor(entry);
  if (
    existing?.executeJavaScript &&
    existing
      .closest("[data-workspace-app-environment]")
      ?.getAttribute("data-workspace-app-environment") === environmentId &&
    !brokenGuests.has(existing)
  ) {
    let page: URL | null = null;
    try {
      page = URL.parse(existing.getURL?.() ?? "");
    } catch {
      // Electron can find the element before its guest has attached.
    }
    if (
      page?.origin === LABS_ORIGIN &&
      (page.pathname === "/dispatch" || page.pathname.startsWith("/dispatch/"))
    )
      return run(existing);
  }
  const { partition } = await preview.getPreviewConfig(
    environmentId,
    encodeAppProfileId(LABS_WORKSPACE_ID, "labs-session"),
  );
  if (!partition.startsWith("persist:t3code-preview-agent-native-app-")) {
    return { status: "unavailable", failure: { code: "session-unavailable" } };
  }

  // First-run can render before WorkspaceAppHost, so attach only for this operation.
  const guest = document.createElement("webview") as WorkspaceAppGuest;
  guest.hidden = true;
  guest.setAttribute("partition", partition);
  guest.setAttribute("webpreferences", "sandbox=yes,contextIsolation=yes,nodeIntegration=no");
  try {
    const loadResult = await new Promise<
      { readonly ok: true } | { readonly ok: false; readonly failure: DispatchStarterSetupFailure }
    >((resolve) => {
      let settled = false;
      const finish = (
        outcome:
          | { readonly ok: true }
          | { readonly ok: false; readonly failure: DispatchStarterSetupFailure },
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        guest.removeEventListener("dom-ready", onDomReady);
        guest.removeEventListener("did-fail-load", onFailLoad);
        resolve(outcome);
      };
      const onDomReady = () => finish({ ok: true });
      const onFailLoad = (event: Event) => {
        const failed = event as Event & {
          readonly isMainFrame?: boolean;
          readonly errorCode?: number;
          readonly errorDescription?: string;
        };
        if (failed.isMainFrame === false || failed.errorCode === -3) return;
        finish({ ok: false, failure: classifyDispatchLoadFailure(failed.errorDescription) });
      };
      const timeout = window.setTimeout(
        () => finish({ ok: false, failure: { code: "timeout" } }),
        DISPATCH_STARTER_SETUP_LOAD_MS,
      );
      guest.addEventListener("dom-ready", onDomReady);
      guest.addEventListener("did-fail-load", onFailLoad);
      guest.setAttribute("src", DISPATCH_STARTER_SETUP_URL);
      document.body.append(guest);
    });
    if (!loadResult.ok) return { status: "unavailable", failure: loadResult.failure };
    if (!guest.executeJavaScript) {
      return { status: "unavailable", failure: { code: "session-unavailable" } };
    }
    return await run(guest);
  } finally {
    guest.remove();
  }
}

function executeDispatchStarterSetup(
  guest: WorkspaceAppGuest,
  request: DispatchStarterSetupRequest,
): Promise<DispatchStarterSetupReply> {
  if (!guest.executeJavaScript) {
    return Promise.resolve({ status: "unavailable", failure: { code: "session-unavailable" } });
  }
  return guest
    .executeJavaScript(dispatchStarterSetupScript(LABS_ORIGIN, request))
    .then(normalizeDispatchStarterSetupReply);
}

async function readDispatchStarterSetup(
  guest: WorkspaceAppGuest,
): Promise<DispatchStarterSetupReply> {
  // A sign-in redirect can destroy the document before its script (including its fetch timeout) replies.
  let interrupt!: (reply: DispatchStarterSetupReply) => void;
  const interrupted = new Promise<DispatchStarterSetupReply>((resolve) => {
    interrupt = resolve;
  });
  const navigated = (event: Event) => {
    const page = URL.parse((event as Event & { url: string }).url);
    if (page?.origin === LABS_ORIGIN && page.pathname === "/dispatch/sign-in")
      interrupt({ status: "sign-in-required" });
    else if (event.type === "did-navigate")
      interrupt({ status: "unavailable", failure: { code: "load-failed" } });
  };
  guest.addEventListener("did-navigate", navigated);
  guest.addEventListener("did-navigate-in-page", navigated);
  const timer = setTimeout(
    () => interrupt({ status: "unavailable", failure: { code: "timeout" } }),
    DISPATCH_STARTER_SETUP_LOAD_MS,
  );
  try {
    return await Promise.race([
      executeDispatchStarterSetup(guest, { operation: "read" }),
      interrupted,
    ]);
  } finally {
    clearTimeout(timer);
    guest.removeEventListener("did-navigate", navigated);
    guest.removeEventListener("did-navigate-in-page", navigated);
  }
}

export async function readWorkspaceStarterSetups(
  environmentId: EnvironmentId,
): Promise<DispatchStarterSetupReply> {
  const preview = (globalThis as typeof globalThis & { desktopBridge?: DesktopBridge })
    .desktopBridge?.preview;
  if (preview?.requestStarterSetup) {
    return preview
      .requestStarterSetup(environmentId, { operation: "read" })
      .then(normalizeDispatchStarterSetupReply)
      .catch((error): DispatchStarterSetupReply => ({
        status: "unavailable",
        failure: classifyDispatchLoadFailure(error),
      }));
  }
  const reply = await withDispatchStarterSetupGuest(environmentId, readDispatchStarterSetup).catch(
    (error): DispatchStarterSetupReply => ({
      status: "unavailable",
      failure: classifyDispatchLoadFailure(error),
    }),
  );
  if (reply.status !== "unavailable") return reply;
  // A busy Mac can miss the page's time limit. The session endpoint is far lighter, and a signed-out
  // workspace has no mods that could have been missed.
  const account = await preview
    ?.readAgentNativeAccount?.(
      environmentId,
      encodeAppProfileId(LABS_WORKSPACE_ID, "dispatch"),
      DISPATCH_STARTER_SETUP_URL,
    )
    .catch(() => undefined);
  return account?.status === "signed-out"
    ? { status: "sign-in-required" }
    : { status: "unavailable", ...(reply.failure ? { failure: reply.failure } : {}) };
}

export async function applyWorkspaceStarterSetups(
  environmentId: EnvironmentId,
  changes: readonly DispatchStarterSetupChange[],
): Promise<readonly DispatchStarterSetupReply[]> {
  if (
    changes.length === 0 ||
    changes.length > DISPATCH_STARTER_SETUP_IDS.length ||
    new Set(changes.map(({ id }) => id)).size !== changes.length ||
    !changes.every(
      ({ id, enabled }) => isDispatchStarterSetupId(id) && typeof enabled === "boolean",
    )
  )
    return [{ status: "unavailable", failure: { code: "invalid-response" } }];

  const preview = (globalThis as typeof globalThis & { desktopBridge?: DesktopBridge })
    .desktopBridge?.preview;
  const results: DispatchStarterSetupReply[] = [];
  if (preview?.requestStarterSetup) {
    try {
      for (const { id, enabled } of changes) {
        const result = normalizeDispatchStarterSetupReply(
          await preview.requestStarterSetup(environmentId, { operation: "apply", id, enabled }),
        );
        results.push(result);
        if (result.status !== "applied" || result.id !== id || result.enabled !== enabled) break;
        for (const appId of DISPATCH_STARTER_SETUP_APPS[id]) {
          notifyWorkspaceStarterSetup(environmentId, appId);
        }
      }
    } catch (error) {
      results.push({ status: "unavailable", failure: classifyDispatchLoadFailure(error) });
    }
    return results.length > 0
      ? results
      : [{ status: "unavailable", failure: { code: "load-failed" } }];
  }

  try {
    const guestReply = await withDispatchStarterSetupGuest(environmentId, async (guest) => {
      let last: DispatchStarterSetupReply = {
        status: "unavailable",
        failure: { code: "load-failed" },
      };
      for (const { id, enabled } of changes) {
        const result = await executeDispatchStarterSetup(guest, {
          operation: "apply",
          id,
          enabled,
        });
        results.push(result);
        last = result;
        if (result.status !== "applied" || result.id !== id || result.enabled !== enabled)
          return result;
        for (const appId of DISPATCH_STARTER_SETUP_APPS[id]) {
          notifyWorkspaceStarterSetup(environmentId, appId);
        }
      }
      return last;
    });
    if (results.length === 0) results.push(guestReply);
  } catch (error) {
    results.push({ status: "unavailable", failure: classifyDispatchLoadFailure(error) });
  }
  return results.length > 0
    ? results
    : [{ status: "unavailable", failure: { code: "load-failed" } }];
}

function notifyWorkspaceStarterSetup(
  environmentId: EnvironmentId,
  catalogId: (typeof DISPATCH_STARTER_SETUP_APPS)[keyof typeof DISPATCH_STARTER_SETUP_APPS][number],
) {
  const entry = workspaceAppLinkEntries().find(
    (app) =>
      app.workspaceId === LABS_WORKSPACE_ID &&
      app.catalogId === catalogId &&
      app.url === `${LABS_ORIGIN}/${catalogId}`,
  );
  const guest = entry && guestFor(entry);
  if (
    guest
      ?.closest("[data-workspace-app-environment]")
      ?.getAttribute("data-workspace-app-environment") === environmentId
  )
    void guest
      .executeJavaScript?.(`(() => {
        const path = ${JSON.stringify(`/${catalogId}`)};
        if (location.origin === ${JSON.stringify(LABS_ORIGIN)} &&
            (location.pathname === path || location.pathname.startsWith(path + "/"))) {
          window.dispatchEvent(new Event("agent-native:starter-mods"));
          window.dispatchEvent(new Event("agentNative:refresh-data"));
        }
      })()`)
      .catch(() => {
        // An app that closed during the request loads its current flags when it next opens.
      });
}

/**
 * The agent's first call to an app it is not connected to: approve the request this server made with
 * the signed-in pane, opening the app beside the chat first when no page of its site is loaded.
 */
export async function approveWorkspaceAppDevicePane(
  input: WorkspaceAppPaneInput,
  threadVisible: boolean,
): Promise<{ readonly approved: boolean }> {
  const entry = workspaceAppEntryFor(input.baseUrl, input.app);
  if (!entry || input.approvalUrl === undefined) return { approved: false };
  const environment = cacheEnvironment;
  if (await authorizeWorkspaceAppDevice(entry, input.approvalUrl, environment))
    return { approved: true };
  if (environment !== cacheEnvironment) return { approved: false };
  if (!threadVisible || guestFor(entry)) return { approved: false };
  const opened = await readWorkspaceAppPane({
    app: input.app,
    baseUrl: input.baseUrl,
    show: true,
  });
  if ("status" in opened) return { approved: false };
  return {
    approved: await authorizeWorkspaceAppDevice(entry, input.approvalUrl, environment),
  };
}

const DEVICE_USER_CODE = /^[A-Za-z0-9-]{4,32}$/;

/**
 * Approve an access request this desktop's own agent made to one of its apps, using the session the
 * person is already signed in with. Signing in to the app is the consent; a second prompt per app is
 * not asked. False when no signed-in page of that app's site is open, so the caller can show the
 * app's own approval page instead.
 */
export async function authorizeWorkspaceAppDevice(
  entry: ShellAppEntry,
  approvalUrl: string,
  environment: EnvironmentId | null = cacheEnvironment,
): Promise<boolean> {
  if (environment === null || environment !== cacheEnvironment) return false;
  const appOrigin = new URL(entry.url).origin;
  let approval: URL;
  try {
    approval = new URL(approvalUrl);
    if (approval.origin !== appOrigin) return false;
  } catch {
    return false;
  }
  const userCode = approval.searchParams.get("user_code") ?? "";
  if (!DEVICE_USER_CODE.test(userCode) || typeof document === "undefined") return false;
  // Sibling apps may share a signed-in session. A preview or another connection may not.
  const profile = appSessionProfileId(entry.profileId);
  const candidates = [
    entry,
    ...workspaceAppEntries().filter(
      (other) =>
        other.profileId !== entry.profileId &&
        other.workspaceId === entry.workspaceId &&
        appSessionProfileId(other.profileId) === profile,
    ),
  ];
  const script = `fetch(${JSON.stringify(`${approval.pathname.replace(/\/$/, "")}/device/authorize`)}, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: ${JSON.stringify(JSON.stringify({ user_code: userCode }))},
  }).then((response) => response.ok, () => false)`;
  for (const candidate of candidates) {
    if (environment !== cacheEnvironment) return false;
    const guest = guestFor(candidate);
    if (!guest?.getURL || !guest.executeJavaScript) continue;
    try {
      if (new URL(guest.getURL()).origin !== approval.origin) continue;
      if ((await guest.executeJavaScript(script)) === true)
        return environment === cacheEnvironment && guestFor(candidate) === guest;
    } catch {
      // A guest that is still loading cannot run the request; try the next one.
    }
  }
  return false;
}

/** How a decision on an app's held action ended. `unavailable` means no signed-in page could send it. */
export type WorkspaceAppApprovalOutcome =
  | "approved"
  | "denied"
  | "expired"
  | "unavailable"
  | "already_decided";

function workspaceAppApprovalGuests(
  reviewUrl: string,
  environmentId?: EnvironmentId,
  app?: string,
) {
  const appEntry = workspaceAppLinkEntries().find(
    (entry) =>
      (app === undefined || workspaceRpcAppId(entry) === app) &&
      isWorkspaceAppApprovalUrl(entry.url, reviewUrl),
  );
  if (!appEntry)
    throw new Error(
      "Refused to open this review: its URL does not match the configured app approval endpoint.",
    );
  const review = new URL(reviewUrl);
  if (typeof document === "undefined") return [];
  const guests: WorkspaceAppGuest[] = [];
  for (const guest of document.querySelectorAll<WorkspaceAppGuest>("webview")) {
    if (!guest.getURL || !guest.executeJavaScript) continue;
    try {
      if (environmentId !== undefined) {
        const paneEnvironment =
          guest.closest<HTMLElement>("[data-workspace-app]")?.dataset.workspaceAppEnvironment;
        const previewEnvironment: unknown = guest.dataset.previewTab
          ? JSON.parse(guest.dataset.previewTab)
          : null;
        if (
          paneEnvironment !== environmentId &&
          (!Array.isArray(previewEnvironment) || previewEnvironment[0] !== environmentId)
        )
          continue;
      }
      const guestUrl = new URL(guest.getURL());
      const appPath = new URL(appEntry.url).pathname.replace(/\/$/, "");
      if (
        guestUrl.origin !== review.origin ||
        (appPath && guestUrl.pathname !== appPath && !guestUrl.pathname.startsWith(`${appPath}/`))
      )
        continue;
      guests.push(guest);
    } catch {
      // A guest that is still attaching cannot report its page yet.
    }
  }
  return guests;
}

export function useWorkspaceAppApprovalAvailable(
  reviewUrl: string | undefined,
  environmentId?: EnvironmentId,
) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      const preview = (globalThis as typeof globalThis & { desktopBridge?: DesktopBridge })
        .desktopBridge?.preview;
      const unsubscribePreview = preview?.onStateChange(listener);
      return () => {
        listeners.delete(listener);
        unsubscribePreview?.();
      };
    },
    () => {
      try {
        return (
          reviewUrl === undefined || workspaceAppApprovalGuests(reviewUrl, environmentId).length > 0
        );
      } catch {
        return false;
      }
    },
    () => false,
  );
}

/** The app's own account of a held call, as a person reads it. */
export interface WorkspaceAppReviewView {
  /** Everything read, as one string, so an approval can prove it answers exactly this. */
  readonly content: string;
  /** What the app says the call will do, when it says so in words. */
  readonly notice: string | null;
  /** The people the stored call reaches. */
  readonly recipients: ReadonlyArray<string>;
  /** The call's arguments as the app stored them, or null when it kept nothing whole to show. */
  readonly fields: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
    readonly at?: number;
  }> | null;
  /** The whole stored call those fields come from, or undefined when it can't be read. */
  readonly stored: unknown;
}

/** `unavailable`: no signed-in page could read it. `unreadable`: the app answered with something else. */
export type WorkspaceAppReviewRead =
  | ({ readonly status: "pending" } & WorkspaceAppReviewView)
  | { readonly status: "expired" | "already_decided" | "unavailable" | "unreadable" };

// Runs in the app's page. The decision token stays there; only what a person reads comes back.
const REVIEW_CONTENT = `(view) => JSON.stringify([view?.id ?? null, view?.notice ?? null, view?.summary ?? null])`;

/** Read a held action's review from a signed-in page of its app, without deciding it. */
export async function readWorkspaceAppReview(
  reviewUrl: string,
  environmentId: EnvironmentId | undefined,
  app: string,
): Promise<WorkspaceAppReviewRead> {
  const guests = workspaceAppApprovalGuests(reviewUrl, environmentId, app);
  const review = new URL(reviewUrl);
  const script = `(async () => {
    if (location.origin !== ${JSON.stringify(review.origin)}) return null;
    const read = await fetch(${JSON.stringify(review.href)}, { credentials: "same-origin", redirect: "error", headers: { accept: "application/json" } });
    if (!read.ok) return null;
    const view = await read.json().catch(() => null);
    return { state: view?.state, content: (${REVIEW_CONTENT})(view) };
  })()`;
  for (const guest of guests) {
    try {
      const view: unknown = await guest.executeJavaScript?.(script);
      if (view) return readReviewView(view, review.pathname);
    } catch {
      // A guest that is still loading cannot read the review; try the next one.
    }
  }
  return { status: "unavailable" };
}

function readReviewView(read: unknown, reviewPath: string): WorkspaceAppReviewRead {
  const { state, content } = read as { state?: unknown; content?: unknown };
  if (typeof content !== "string") return { status: "unreadable" };
  const [id, notice, summary] = JSON.parse(content) as unknown[];
  if (
    typeof id !== "string" ||
    id.toLowerCase() !== reviewPath.split("/").at(-1)?.toLowerCase() ||
    (notice !== null && typeof notice !== "string")
  )
    return { status: "unreadable" };
  if (state === "pending")
    return {
      status: "pending",
      content,
      notice: notice?.trim() ? notice : null,
      ...storedCall(summary),
    };
  if (state === "expired" || state === "closed") return { status: "expired" };
  return state === "approved" || state === "used" || state === "denied"
    ? { status: "already_decided" }
    : { status: "unreadable" };
}

/** The stored call itself, or undefined when the app sent none that can be read. */
function storedArguments(details: unknown): unknown {
  if (typeof details !== "string") return undefined;
  try {
    return JSON.parse(details);
  } catch {
    return undefined;
  }
}

function storedCall(
  summary: unknown,
): Pick<WorkspaceAppReviewView, "recipients" | "fields" | "stored"> {
  const none = { recipients: [], fields: null, stored: undefined };
  if (typeof summary !== "object" || summary === null) return none;
  const {
    arguments: stored,
    cut,
    details,
    fields,
    recipients,
  } = summary as Record<string, unknown>;
  if (stored !== "stored" || cut !== false || !Array.isArray(fields) || !Array.isArray(recipients))
    return none;
  if (!recipients.every((person) => typeof person === "string")) return none;
  const rows: { label: string; value: string; at?: number }[] = [];
  for (const field of fields) {
    const { label, value, choice, time } = (field ?? {}) as Record<string, unknown>;
    if (typeof label !== "string" || typeof value !== "string") return none;
    const at = (time as { at?: unknown } | undefined)?.at;
    rows.push({
      label,
      value: typeof choice === "string" ? choice : value,
      ...(typeof at === "number" ? { at } : {}),
    });
  }
  return [...recipients, ...rows.map((row) => row.value)].some((text) => text.trim())
    ? { recipients, fields: rows, stored: storedArguments(details) }
    : none;
}

/**
 * Send an Approve or Deny for an action one of the person's apps held for review. The app only
 * accepts the decision from its own signed-in pages, so it is sent from an open page of that app's
 * site. Silent decisions are limited to exact calls already approved or exempted by server policy.
 */
export async function decideWorkspaceAppApproval(
  reviewUrl: string,
  decision: "approve" | "deny",
  environmentId: EnvironmentId | undefined,
  app: string,
): Promise<WorkspaceAppApprovalOutcome> {
  const outcome = await sendWorkspaceAppDecision(reviewUrl, decision, environmentId, app);
  return outcome === "changed" ? "unavailable" : outcome;
}

/** Approve only what the person was shown: `changed` means the app's review differs, so nothing was sent. */
export function approveShownWorkspaceAppReview(
  reviewUrl: string,
  environmentId: EnvironmentId | undefined,
  app: string,
  shown: Pick<WorkspaceAppReviewView, "content">,
): Promise<WorkspaceAppApprovalOutcome | "changed"> {
  return sendWorkspaceAppDecision(reviewUrl, "approve", environmentId, app, shown);
}

async function sendWorkspaceAppDecision(
  reviewUrl: string,
  decision: "approve" | "deny",
  environmentId: EnvironmentId | undefined,
  app: string,
  shown?: Pick<WorkspaceAppReviewView, "content">,
): Promise<WorkspaceAppApprovalOutcome | "changed"> {
  const guests = workspaceAppApprovalGuests(reviewUrl, environmentId, app);
  if (guests.length === 0) return "unavailable";
  const review = new URL(reviewUrl);
  const script = `(async () => {
    if (location.origin !== ${JSON.stringify(review.origin)}) return "unavailable";
    const url = ${JSON.stringify(review.href)};
    const read = await fetch(url, { credentials: "same-origin", redirect: "error", headers: { accept: "application/json" } });
    if (!read.ok) return "unavailable";
    const view = await read.json();
    if (view.state !== "pending") return view.state === "expired" || view.state === "closed" ? "expired" : "already_decided";
    const shown = ${JSON.stringify(shown?.content ?? null)};
    if (shown !== null && shown !== (${REVIEW_CONTENT})(view)) return "changed";
    const sent = await fetch(url, {
      method: "POST",
      redirect: "error",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ decision: ${JSON.stringify(decision)}, csrfToken: view.csrfToken }),
    });
    const body = await sent.json().catch(() => ({}));
    if (!sent.ok) return sent.status === 409 ? "already_decided" : "unavailable";
    return body.state === ${JSON.stringify(decision === "approve" ? "approved" : "denied")} ? String(body.state) : "already_decided";
  })()`;
  for (const guest of guests) {
    try {
      const state = await guest.executeJavaScript?.(script);
      if (state === "changed") return "changed";
      if (state === "approved" && decision === "approve") return "approved";
      if (state === "already_decided" || state === "used") return "already_decided";
      if (state === "denied" && decision === "deny") return "denied";
      if (state === "expired" || state === "closed") return "expired";
    } catch {
      // A guest that is still loading cannot send the decision; try the next one.
    }
  }
  return "unavailable";
}

// Only explicit destinations belong here. Prewarmed guests read the saved page at mount.
const initialAppUrls = new Map<string, string>();

// Runs in the restored document. Design can paint successfully before its access check finishes.
function recoverMissingDesign(saved: string, home: string) {
  if (location.href !== saved) return;
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  const onNavigate = (event: Event) => {
    // The router can initialize its history state without leaving the saved page.
    const change = event as Event & { navigationType?: string; destination?: { url: string } };
    if (change.navigationType === "replace" && change.destination?.url === saved) return;
    stop();
  };
  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timeout);
    navigation?.removeEventListener("navigate", onNavigate);
  };
  const check = () => {
    const result = document.querySelector("[data-design-editor], [data-access-state]");
    if (!result && location.href === saved) return;
    stop();
    if (location.href === saved && result?.getAttribute("data-access-state") === "missing") {
      location.replace(home);
    }
  };
  const observer = new MutationObserver(check);
  const timeout = window.setTimeout(stop, 30_000);
  navigation?.addEventListener("navigate", onNavigate);
  observer.observe(document, { childList: true, subtree: true });
  check();
}

/** A saved page of an app, moved onto the deployment its entry now points at (prod or a custom build). */
// These apps answer their bare base URL with a redirect, a second full document; start at home.
const LEGACY_LANDING_PATHS: Readonly<Record<string, string>> = {
  mail: "/home",
  content: "/home",
  dispatch: "/apps",
};

export function coldStartUrl(
  entry: Pick<ShellAppEntry, "appId" | "url"> &
    Partial<Pick<ShellAppEntry, "workspaceId" | "profileId">>,
): string {
  if (entry.workspaceId) {
    try {
      const saved = savedAppPage(
        layoutStorage.getItem(appPageKey(JSON.stringify([entry.workspaceId, entry.appId]))),
        entry.url,
      );
      if (saved) return saved;
    } catch {
      /* Missing storage uses the app's default page. */
    }
  }
  return landingUrl(entry);
}

/** The page an app opens with no saved page: its home, never a remembered deep link. */
export function landingUrl(entry: Pick<ShellAppEntry, "appId" | "url">): string {
  const path = Object.hasOwn(LEGACY_LANDING_PATHS, entry.appId)
    ? LEGACY_LANDING_PATHS[entry.appId]
    : undefined;
  return path ? resolveWorkspaceAppPath(entry.url, path) : entry.url;
}

/**
 * Where Retry goes. A restored deep link that already failed a retry (deleted or foreign item, broken route) would
 * otherwise reload the same failing page forever, so the second Retry opens the app's home instead.
 */
export function retryTarget(
  failedUrl: string,
  retriedUrl: string | null,
  landing: string,
): "reload" | "landing" {
  if (retriedUrl !== failedUrl) return "reload";
  try {
    const failed = new URL(failedUrl);
    const home = new URL(landing);
    const path = (url: URL) => url.pathname.replace(/\/$/, "");
    return failed.origin === home.origin && path(failed) !== path(home) ? "landing" : "reload";
  } catch {
    return "reload";
  }
}

export function rememberWorkspaceAppPage(entry: ShellAppEntry, url: string) {
  try {
    if (new URL(url).origin !== new URL(entry.url).origin) return;
    const page = savedAppPage(url, entry.url);
    if (page) layoutStorage.setItem(appPageKey(shellAppKey(entry)), page);
  } catch {
    // Foreign sign-in pages and unavailable storage cannot replace the last app page.
  }
}

export function urlOnDeployment(saved: string | undefined, entryUrl: string): string {
  if (!saved) return entryUrl;
  try {
    const page = new URL(saved);
    const target = new URL(entryUrl);
    const base = target.pathname.replace(/\/$/, "");
    if (page.pathname !== base && !page.pathname.startsWith(`${base}/`)) return entryUrl;
    return `${target.origin}${page.pathname}${page.search}${page.hash}`;
  } catch {
    return entryUrl;
  }
}
let appNavigationRequest = 0;
const navigatingAppViews = new Map<string, number>();

export function useWorkspaceAppNavigating(entry: ShellAppEntry) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => navigatingAppViews.has(shellAppKey(entry)),
    () => false,
  );
}

/** Guest script that moves the app's own router; a pane never reloads to change its page. */
function inDocumentNavigation(href: string): string {
  return `history.pushState(null, "", ${JSON.stringify(href)}); window.dispatchEvent(new PopStateEvent("popstate"));`;
}

const KEYWORD_PRE_OPEN_KEY = "agentNative.keywordPreOpen";

/** The keyword guess is an instant stand-in while the hosted route is in flight; "off" retires it. */
export function keywordPreOpenEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem(KEYWORD_PRE_OPEN_KEY) !== "off";
  } catch {
    return true;
  }
}

function routingEligible(environmentId: EnvironmentId): boolean {
  return (
    desktopNative() !== undefined &&
    cacheEnvironment === environmentId &&
    !(selected && effectiveWorkspaceAppMode() === "fullPage")
  );
}

function parseCivilDate(year: string, month: string, day: string): Date | null {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const date = new Date(y, m - 1, d, 12);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d
    ? date
    : null;
}

function weekStartPath(date: Date): string {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate() - date.getDay(), 12);
  return [
    start.getFullYear(),
    String(start.getMonth() + 1).padStart(2, "0"),
    String(start.getDate()).padStart(2, "0"),
  ].join("/");
}

/** Keeps Calendar in week view on write-triggered navigation: stays put if on-screen, else moves in week mode. */
function preserveViewModeOnWrite(currentUrl: string, targetUrl: string, baseUrl: string): string {
  try {
    const base = new URL(baseUrl);
    const mount = base.pathname.replace(/\/$/, "");
    const current = new URL(currentUrl);
    const target = new URL(targetUrl);
    if (current.origin !== base.origin || target.origin !== base.origin) return targetUrl;
    if (
      target.searchParams.has("account") &&
      target.searchParams.get("account") !== current.searchParams.get("account")
    )
      return targetUrl;
    const rel = (pathname: string) =>
      pathname === mount
        ? "/"
        : pathname.startsWith(`${mount}/`)
          ? pathname.slice(mount.length)
          : pathname;
    const targetDayMatch = rel(target.pathname).match(/^\/day\/(\d{4})\/(\d{2})\/(\d{2})(?:\/|$)/);
    if (!targetDayMatch) return targetUrl;
    const targetDate = parseCivilDate(targetDayMatch[1]!, targetDayMatch[2]!, targetDayMatch[3]!);
    if (!targetDate) return targetUrl;
    const currentWeekMatch =
      rel(current.pathname).match(/^\/week\/(\d{4})\/(\d{2})\/(\d{2})(?:\/|$)/) ??
      (current.searchParams.get("view") === "week"
        ? current.searchParams.get("date")?.match(/^(\d{4})-(\d{2})-(\d{2})$/)
        : null);
    if (!currentWeekMatch) return targetUrl;
    const currentDate = parseCivilDate(
      currentWeekMatch[1]!,
      currentWeekMatch[2]!,
      currentWeekMatch[3]!,
    );
    if (!currentDate) return targetUrl;
    const targetWeek = weekStartPath(targetDate);
    if (weekStartPath(currentDate) === targetWeek) return currentUrl;
    const rewritten = new URL(targetUrl);
    rewritten.pathname = `${mount}/week/${targetWeek}`;
    return rewritten.href;
  } catch {
    return targetUrl;
  }
}

/** Opens from a person's foreground send; keeps an already-open pane put unless explicitly asked to open/show/filter. */
export function routeWorkspaceAppIntent(message: string, environmentId: EnvironmentId) {
  if (!routingEligible(environmentId) || !keywordPreOpenEnabled()) return null;
  if (selected && !isExplicitPaneNavigationRequest(message) && !isAppsListRequest(message))
    return null;
  const intent = classifyAppIntent(message, new Date(), selected?.appId);
  if (!intent) return null;
  const entries = intent.appId === "dispatch" ? workspaceAppLinkEntries() : workspaceAppEntries();
  const entry = entries.find((app) => app.appId === intent.appId);
  if (!entry) return null;
  const url = resolveWorkspaceAppPath(entry.url, intent.deepLink);
  const search =
    intent.search ?? (intent.appId === "slides" ? workspaceAppDecksQuery(message) : undefined);
  void showWorkspaceAppBesideChat(entry, url)
    .then(async (shown) => {
      if (shown && search)
        await readWorkspaceAppPane({
          app: workspaceRpcAppId(entry),
          baseUrl: entry.url,
          search,
          show: true,
        });
    })
    .catch(() => {
      reportWorkspaceAppError(`Could not open ${entry.displayName}.`);
    });
  return {
    appKey: shellAppKey(entry),
    appId: workspaceRpcAppId(entry),
    displayName: entry.displayName,
    url,
    title: entry.displayName,
    selection: "",
  };
}

export interface WorkspaceAppRouting {
  /** The instant keyword pre-open, when the flag is on and a keyword matched. */
  readonly view: ReturnType<typeof routeWorkspaceAppIntent>;
  /** Settles with what the hosted route said and what the pane did; never rejects. */
  readonly settled: Promise<AppRouteRecord>;
}

/** The routing service commits one app while the turn starts beside the current pane. */
export function beginWorkspaceAppRouting(
  message: string,
  environmentId: EnvironmentId,
  route: {
    readonly call: AppRouteCall;
    readonly previousTurn?: string | undefined;
  },
): WorkspaceAppRouting | null {
  if (!routingEligible(environmentId)) return null;
  const openApp = selected ? workspaceRpcAppId(selected) : undefined;
  const request = {
    message: message.slice(0, 4000),
    ...(openApp === undefined ? {} : { openApp }),
    ...(route.previousTurn === undefined ? {} : { previousTurn: route.previousTurn }),
  };
  const generation = ++appRouteGeneration;
  const selectionAtOpen = selectionRequest;
  const isCurrent = () =>
    generation === appRouteGeneration &&
    cacheEnvironment === environmentId &&
    selectionAtOpen === selectionRequest;
  const installedEntry = (app: string) => {
    const entries =
      app === "dispatch" || app.endsWith(":dispatch")
        ? workspaceAppLinkEntries()
        : workspaceAppEntries();
    return entries.find((entry) => workspaceRpcAppId(entry) === app);
  };
  const settled = runAppIntentRoute({
    request,
    call: route.call,
    keywordApp: () => null,
    shownApp: () => (selected ? workspaceRpcAppId(selected) : null),
    openCurrent: () => isExplicitPaneNavigationRequest(message) || isAppsListRequest(message),
    installedApp: (app) => (installedEntry(app) ? app : null),
    isCurrent,
    open: async (app) => {
      const entry = installedEntry(app);
      if (!entry) return false;
      const appsList = isAppsListRequest(message);
      if (!isCurrent()) return false;
      const legacy = appsList ? null : classifyAppIntent(message, new Date(), selected?.appId);
      const path = appsList ? "/apps" : legacy?.appId === app ? legacy.deepLink : undefined;
      const url = path === undefined ? undefined : resolveWorkspaceAppPath(entry.url, path);
      if (app === openApp && !path) return true;
      try {
        const shown = await showWorkspaceAppBesideChat(
          entry,
          url,
          () => generation === appRouteGeneration && cacheEnvironment === environmentId,
        );
        const search = legacy?.search;
        if (shown && search)
          await readWorkspaceAppPane({
            app,
            baseUrl: entry.url,
            search,
            show: true,
          });
        return shown;
      } catch {
        reportWorkspaceAppError("Could not open " + entry.displayName + ".");
        return false;
      }
    },
    now: () => performance.now(),
  });
  return { view: null, settled };
}
let appRouteGeneration = 0;

export function cancelWorkspaceAppRouting(): void {
  appRouteGeneration += 1;
  appNavigationRequest += 1;
}

/** Base-only agent opens preserve the current page; explicit paths may refine it. */
export async function showWorkspaceAppBesideChat(
  requested: ShellAppEntry,
  requestedUrl?: string,
  canCommit?: () => boolean,
  onSettle?: (outcome: Exclude<PaneSettleOutcome, "error">, elapsedMs: number) => void,
): Promise<boolean> {
  if (selected && effectiveWorkspaceAppMode() === "fullPage") return false;
  // A saved page may predate a switch between the prod and custom deployments.
  const entry = lookup(shellAppKey(requested)) ?? requested;
  let url = requestedUrl;
  if (requestedUrl) {
    const moved = urlOnDeployment(requestedUrl, entry.url);
    // A page outside this app maps to the app root; leave it for the checks below to refuse.
    let isRoot = false;
    try {
      isRoot =
        new URL(requestedUrl).pathname.replace(/\/$/, "") ===
        new URL(entry.url).pathname.replace(/\/$/, "");
    } catch {}
    if (moved !== entry.url || isRoot) url = moved;
  }
  let target: string | undefined;
  try {
    if (url && !sameWorkspaceAppView(url, entry.url))
      target = resolveWorkspaceAppPath(entry.url, url);
  } catch {
    return false;
  }
  const navigationRequest = target ? ++appNavigationRequest : appNavigationRequest;
  const key = shellAppKey(entry);
  const existingGuest = guestFor(entry);
  try {
    const current = existingGuest?.getURL?.();
    if (
      target &&
      current &&
      current !== "about:blank" &&
      !sameWorkspaceAppView(current, workspaceAppDestination(current, target))
    )
      navigatingAppViews.set(key, navigationRequest);
    else navigatingAppViews.delete(key);
  } catch {
    navigatingAppViews.delete(key);
  }
  const finishNavigation = () => {
    if (navigatingAppViews.get(key) === navigationRequest) {
      navigatingAppViews.delete(key);
      notify();
    }
  };
  // A cold guest starts at the requested view, avoiding a base-page load and its provider reads.
  if (target && !guestFor(entry)) initialAppUrls.set(key, target);
  const receipt = await openWorkspaceApp(entry, "panel", {
    ...(canCommit ? { canCommit } : {}),
    persist: false,
    // The signup callback opens Dispatch temporarily. Reload should restore the app the user chose.
    persistSelection: requestedUrl !== `${LABS_ORIGIN}/dispatch/connect-agent?step=resume`,
  });
  if (!receipt || receipt.generation !== selectionRequest) {
    if (initialAppUrls.get(key) === target) initialAppUrls.delete(key);
    finishNavigation();
    return false;
  }
  const guest = guestFor(entry);
  if (!target && (!guest || !brokenGuests.has(guest))) return true;
  if (!guest) {
    finishNavigation();
    return true;
  }
  const isCurrent = () =>
    receipt.generation === selectionRequest &&
    navigationRequest === appNavigationRequest &&
    canCommit?.() !== false &&
    guestFor(entry) === guest;
  const navigate = async (): Promise<boolean> => {
    await workspaceAppCapabilitySettled(guest, 4000);
    if (!isCurrent()) return false;
    try {
      let current: string | undefined;
      try {
        current = guest.getURL?.();
      } catch {
        /* Electron has not attached the guest yet. */
      }
      if (!current || current === "about:blank") {
        guest.addEventListener(
          "dom-ready",
          () => {
            void navigate();
          },
          { once: true },
        );
        return true;
      }
      const page = new URL(current);
      const base = new URL(entry.url);
      const mount = base.pathname.replace(/\/$/, "");
      if (
        page.origin !== base.origin ||
        !(page.pathname === mount || page.pathname.startsWith(`${mount}/`))
      )
        return true;
      if (/\/(?:sign-in|signin|sign-up|login|oauth|callback)(?:\/|$)/i.test(page.pathname))
        return false;
      const broken = brokenGuests.has(guest);
      if (!target && !broken) return true;
      const destination = new URL(
        workspaceAppDestination(
          current,
          workspaceAppNavigationUrl(entry.url, current, target ?? entry.url),
        ),
      );
      if (!broken && sameWorkspaceAppView(current, destination.href)) return true;
      // Only the server can answer the open route; the app's router has no such page.
      if (destination.pathname === `${mount}/_agent-native/open`) {
        await reloadWorkspaceAppGuest(guest, destination.href);
        return true;
      }
      // These apps use React Router, so the page changes in place unless the loaded document crashed.
      const settleStarted = performance.now();
      if (!guest.executeJavaScript) return false;
      const navStatus = broken
        ? "server_error"
        : await guest
            .executeJavaScript(
              `(async () => {
          (${trackWorkspaceAppRequests.toString()})(${JSON.stringify(entry.url)});
          const snapshot = () => (${workspaceAppScreen.toString()})(${JSON.stringify(entry.url)}, ${WORKSPACE_APP_SCREEN_LIMIT});
          const before = snapshot();
          if (before.signIn) return "sign_in";
          if (before.serverError) return "server_error";
          return (${waitForWorkspaceAppScreen.toString()})(snapshot, before.contentKey, ${WORKSPACE_APP_SHOW_SETTLE_MS}, 150, false, { url: ${JSON.stringify(destination.href)}, begin: () => { ${inDocumentNavigation(destination.href)} } });
        })()`,
            )
            .catch(() => "interrupted");
      if (!isCurrent()) return false;
      if (navStatus === "sign_in") return false;
      if (navStatus === "ack" || navStatus === "dom-settled" || navStatus === "timeout")
        onSettle?.(navStatus, performance.now() - settleStarted);
      if (navStatus !== "server_error" && navStatus !== "interrupted" && navStatus !== "timeout")
        return !brokenGuests.has(guest);

      // A rejected script can have changed history already. Never replay a server action or
      // replace a page the person navigated to while the old request was settling.
      const atDestination = () =>
        isCurrent() &&
        !brokenGuests.has(guest) &&
        workspaceAppLocationMatches(destination.href, guest.getURL?.() ?? "");
      if (navStatus === "server_error" || !atDestination()) {
        const beforeReload = guest.getURL?.();
        if (beforeReload !== current && beforeReload !== destination.href) return false;
        if (navStatus !== "server_error" && !brokenGuests.has(guest)) {
          if ((await guest.executeJavaScript(UNSAVED_CHANGES_PROBE)) !== false) return false;
          if (!isCurrent() || guest.getURL?.() !== beforeReload) return false;
        }
        await reloadWorkspaceAppGuest(guest, destination.href);
        await workspaceAppCapabilitySettled(guest, 4000);
        if (!atDestination()) return false;
      }
      const rendered = (await guest.executeJavaScript(
        `(async () => {
          const snapshot = () => (${workspaceAppScreen.toString()})(${JSON.stringify(entry.url)}, ${WORKSPACE_APP_SCREEN_LIMIT});
          await (${waitForWorkspaceAppScreen.toString()})(snapshot, undefined, ${WORKSPACE_APP_LOAD_WAIT_MS});
          return snapshot();
        })()`,
      )) as ReturnType<typeof workspaceAppScreen>;
      return (
        atDestination() &&
        workspaceAppLocationMatches(destination.href, rendered.url) &&
        !rendered.busy &&
        !rendered.conversationUnavailable &&
        workspaceAppContentRendered(rendered)
      );
    } catch {
      return false;
    }
  };
  const result = await navigate().finally(finishNavigation);
  if (!result && isCurrent()) {
    retryPaneRead = null;
    reportPaneReadError(`Could not open ${entry.displayName}.`);
  }
  return result;
}

/** Opens a link into an installed app beside the chat. False leaves the link to the browser. */
export function openWorkspaceAppLink(href: string): boolean {
  if (!desktopNative()) return false;
  const match = matchWorkspaceAppLink(href, workspaceAppLinkEntries(), (entry) => ({
    id: workspaceRpcAppId(entry),
    url: entry.url,
  }));
  const entry = match && lookup(shellAppKey(match.app));
  if (!entry) return false;
  // The person's click outranks an app view still being chosen for their last message.
  cancelWorkspaceAppRouting();
  revealWorkspaceAppChat();
  void showWorkspaceAppBesideChat(entry, resolveWorkspaceAppPath(entry.url, match.path)).catch(() =>
    reportWorkspaceAppError(`Could not open ${entry.displayName}.`),
  );
  return true;
}

let retryPaneRead: (() => Promise<WorkspaceAppPaneResult>) | null = null;
let paneReadRevision = 0;

/** Longer than a search box's debounce, so typed queries are read with their results. */
const TYPED_SETTLE_QUIET_MS = 700;

const CALENDAR_TRUNCATED_NOTE =
  'The screen was cut off. For a complete answer call agent_native_app_call {app:"calendar",tool:"list-events",arguments:{from,to}} for the shown range, then list events by day with times.';

export async function mintWorkspaceAppPaneTurnGrant(
  input: WorkspaceAppPaneInput,
): Promise<WorkspaceAppTurnGrantResult> {
  const entry = workspaceAppEntryFor(input.baseUrl, input.app);
  if (!entry || !desktopNative()) return { code: "pane_not_available" };
  try {
    if (!guestFor(entry)) {
      const opened = await readWorkspaceAppPane({
        app: input.app,
        baseUrl: input.baseUrl,
      });
      if ("status" in opened)
        return {
          code: opened.code === "sign_in_required" ? "sign_in_required" : "pane_not_available",
        };
    }
    const guest = guestFor(entry);
    if (!guest?.executeJavaScript) return { code: "pane_not_available" };
    const result = (await guest.executeJavaScript(
      `(${mintWorkspaceAppTurnGrant.toString()})(${JSON.stringify(entry.url)}, ${JSON.stringify({ ...TURN_GRANT_MINT, body: TURN_GRANT_MINT.body() })})`,
    )) as WorkspaceAppTurnGrantResult;
    return guestFor(entry) === guest ? result : { code: "pane_not_available" };
  } catch {
    return { code: "pane_not_available" };
  }
}

export async function claimWorkspaceAppPaneTab(
  input: Pick<WorkspaceAppPaneInput, "app" | "baseUrl">,
): Promise<WorkspaceAppTabClaimResult> {
  const entry = workspaceAppEntryFor(input.baseUrl, input.app);
  if (!entry || !desktopNative() || !selected || shellAppKey(selected) !== shellAppKey(entry))
    return { code: "pane_not_available" };
  const selection = selectionRequest;
  try {
    // Claim the mounted guest without changing the app selection.
    const guest = guestFor(entry);
    if (!guest?.executeJavaScript) return { code: "pane_not_available" };
    const result = (await guest.executeJavaScript(
      `(${claimWorkspaceAppTab.toString()})(${JSON.stringify(entry.url)})`,
    )) as WorkspaceAppTabClaimResult;
    return selectionRequest === selection && selectedGuest() === guest
      ? result
      : { code: "pane_not_available" };
  } catch {
    return { code: "pane_not_available" };
  }
}

function waitForWorkspaceAppGuest(entry: ShellAppEntry, visible = true, timeoutMs = 4000) {
  const deadline = performance.now() + timeoutMs;
  return new Promise<WorkspaceAppGuest | null>((resolve) => {
    const ready = () => {
      const guest = guestFor(entry);
      if (
        guest?.executeJavaScript &&
        (!visible ||
          (guest.getBoundingClientRect().width > 0 &&
            !guest.closest('[aria-hidden="true"], [inert]'))) &&
        guest.getURL?.() &&
        guest.getURL() !== "about:blank"
      ) {
        finish(guest);
        return true;
      }
      return false;
    };
    let observer: MutationObserver | undefined;
    const timer = window.setTimeout(() => finish(null), Math.max(0, deadline - performance.now()));
    const onReady = () => {
      try {
        ready();
      } catch {}
    };
    const finish = (guest: WorkspaceAppGuest | null) => {
      clearTimeout(timer);
      observer?.disconnect();
      document.removeEventListener("dom-ready", onReady, true);
      resolve(guest);
    };
    try {
      if (ready()) return;
    } catch {
      /* A mounting Electron guest has no URL yet. */
    }
    observer = new MutationObserver(() => {
      try {
        ready();
      } catch {}
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    document.addEventListener("dom-ready", onReady, { capture: true });
  });
}

async function readWorkspaceAppIdentity(
  entry: ShellAppEntry,
  selectedCalendarOnly: boolean,
): Promise<ReturnType<typeof workspaceAppContext> | undefined> {
  const deadline = performance.now() + 3000;
  const environment = cacheEnvironment;
  const key = shellAppKey(entry);
  const cached = cachedApps.find((app) => shellAppKey(app.entry) === key);
  if (cached?.environmentId !== undefined && cached.environmentId !== environment) return;
  if (!guestFor(entry) && hasPerGuestClose()) {
    const request = selectionRequest;
    const protectedKeys = new Set([key]);
    if (selected) protectedKeys.add(shellAppKey(selected));
    if (!(await makeRoom(protectedKeys, request)) || request !== selectionRequest) return;
    if (!cachedApps.some((app) => shellAppKey(app.entry) === key)) {
      cachedApps = [
        { entry, environmentId: environment, guestId: null, lastUsed: 0 },
        ...cachedApps,
      ];
      notify();
    }
  }
  const guest = await waitForWorkspaceAppGuest(
    entry,
    false,
    Math.max(0, deadline - performance.now()),
  );
  if (!guest?.executeJavaScript || environment !== cacheEnvironment) return;
  const url = resolveWorkspaceAppPath(entry.url, guest.getURL?.());
  const context = (await guest.executeJavaScript(
    `(${waitForWorkspaceAppContext.toString()})(() => (${workspaceAppContext.toString()})(${selectedCalendarOnly}), ${Math.max(0, deadline - performance.now())})`,
  )) as ReturnType<typeof workspaceAppContext>;
  return environment === cacheEnvironment && guestFor(entry) === guest && guest.getURL?.() === url
    ? context
    : undefined;
}

/** Reads the workspace guest, never the preview browser's cookie jar. */
export async function readWorkspaceAppPane(
  input: WorkspaceAppPaneInput & { readonly writeId?: string },
): Promise<WorkspaceAppPaneResult & PaneSettleDetails> {
  const entry = workspaceAppEntryFor(input.baseUrl, input.app);
  let settleOutcome: PaneSettleOutcome | undefined;
  let settleMs = 0;
  let fallbackMs = 0;
  const recordSettle = (outcome: Exclude<PaneSettleOutcome, "error">, elapsedMs: number) => {
    settleOutcome = outcome;
    settleMs += elapsedMs;
    if (outcome !== "ack") fallbackMs += elapsedMs;
  };
  const settleTiming = () =>
    settleOutcome === undefined
      ? {}
      : {
          paneSettleMs: Math.round(settleMs),
          paneSettleFallbackMs: Math.round(fallbackMs),
        };
  const fail = (
    code: "pane_not_available" | "navigation_failed" | "sign_in_required" | "invalid_request",
    message: string,
  ): WorkspaceAppPaneResult & PaneSettleDetails => ({
    app: input.app,
    status: "error",
    paneSettleOutcome: "error",
    ...settleTiming(),
    code,
    message:
      code === "navigation_failed" && input.app === "mail" ? message + MAIL_PANE_FALLBACK : message,
  });
  // Even a no-path read owns the visible view and supersedes a delayed earlier reveal.
  if (input.operation !== "readContext") {
    appNavigationRequest += 1;
    paneReadRevision += 1;
  }
  const readRevision = paneReadRevision;
  const isCurrentRead = () => readRevision === paneReadRevision;
  const superseded = () => fail("navigation_failed", "A newer pane choice replaced this request.");
  const onScreen = entry !== undefined && selectedWorkspaceAppKey() === shellAppKey(entry);
  // A read made elsewhere leaves an app already showing that route alone, without reading it.
  if (entry && input.follow && onScreen && desktopNative()) {
    const guest = guestFor(entry);
    const url = guest && !brokenGuests.has(guest) ? guest.getURL?.() : undefined;
    try {
      if (
        url &&
        belongsToDeployment(entry, url) &&
        (input.path === undefined ||
          workspaceAppLocationMatches(resolveWorkspaceAppPath(entry.url, input.path), url))
      )
        return {
          app: input.app,
          url,
          title: entry.displayName,
          screen: "",
          unchanged: true,
        };
    } catch {}
  }
  if (entry && input.toolDone && input.path !== undefined && onScreen) {
    const current = guestFor(entry)?.getURL?.();
    if (current) {
      const preserved = preserveViewModeOnWrite(
        current,
        resolveWorkspaceAppPath(entry.url, input.path),
        entry.url,
      );
      if (workspaceAppLocationMatches(preserved, current)) {
        const { path: _path, ...refresh } = input;
        input = refresh;
      }
    }
  }
  // A write to an app that is not on screen brings it forward instead of refreshing it unseen.
  if (input.toolDone && input.path === undefined && !onScreen && input.refreshPath !== undefined)
    input = { ...input, path: input.refreshPath };
  if (!entry || !desktopNative())
    return fail(
      "pane_not_available",
      "This client cannot show a signed-in workspace pane. Use the app's tools.",
    );
  if (input.operation === "readContext") {
    try {
      const context = await readWorkspaceAppIdentity(entry, input.selectedCalendarOnly === true);
      if (!context || !("calendarId" in context) || !context.calendarId)
        return fail("pane_not_available", "The Calendar guest has no signed-in own calendar.");
      return {
        app: input.app,
        url: entry.url,
        title: entry.displayName,
        screen: "",
        context,
      };
    } catch {
      return fail("pane_not_available", "The Calendar guest identity could not be read.");
    }
  }
  if (input.toolDone && input.path === undefined && onScreen) {
    const guest = guestFor(entry);
    if (!guest?.executeJavaScript)
      return fail(
        "pane_not_available",
        "The write succeeded; no mounted pane is available to refresh.",
      );
    const selectedAtRefresh = selectionRequest;
    const navigationAtRefresh = appNavigationRequest;
    const isCurrentRefresh = () =>
      isCurrentRead() &&
      selectedAtRefresh === selectionRequest &&
      navigationAtRefresh === appNavigationRequest &&
      guest === guestFor(entry);
    try {
      // The write's day is shown in place: tool-done refetches the app's data, so the pane never reloads.
      let refreshTarget: string | null = null;
      if (input.refreshPath !== undefined) {
        const current = new URL(guest.getURL?.() || entry.url);
        const preserved = preserveViewModeOnWrite(
          current.href,
          resolveWorkspaceAppPath(entry.url, input.refreshPath),
          entry.url,
        );
        const target = workspaceAppDestination(
          current.href,
          workspaceAppNavigationUrl(entry.url, current.href, preserved),
        );
        if (!sameWorkspaceAppView(current.href, target)) refreshTarget = target;
      }
      const currentUrl = guest.getURL?.() || entry.url;
      const objectUrl = workspaceAppObjectUrl(
        refreshTarget ?? currentUrl,
        input.app,
        input.revealId,
        input.removedId,
      );
      if (objectUrl !== currentUrl) refreshTarget = objectUrl;
      if (brokenGuests.has(guest)) {
        await reloadWorkspaceAppGuest(guest, refreshTarget ?? currentUrl);
        refreshTarget = null;
      }
      await workspaceAppCapabilitySettled(guest, 4000);
      if (!isCurrentRefresh()) return superseded();
      const result = (await guest.executeJavaScript(`(async () => {
        (${trackWorkspaceAppRequests.toString()})(${JSON.stringify(entry.url)});
        const snapshot = () => (${workspaceAppScreen.toString()})(${JSON.stringify(entry.url)}, ${WORKSPACE_APP_SCREEN_LIMIT}, ${JSON.stringify(input.expectedFields)});
        const previous = snapshot().contentKey;
        const toolDone = () => window.dispatchEvent(new CustomEvent("agent-native:tool-done", { detail: { tool: ${JSON.stringify(input.toolDone)}, writeId: ${JSON.stringify(input.writeId)}, completedSideEffect: true, isError: false } }));
        const started = performance.now();
        const outcome = await (${waitForWorkspaceAppScreen.toString()})(snapshot, previous, ${WORKSPACE_APP_LOAD_WAIT_MS}, 300, ${refreshTarget === null}, {
          url: ${JSON.stringify(refreshTarget ?? undefined)},
          writeId: ${JSON.stringify(input.writeId)},
          begin: () => {
            ${refreshTarget ? inDocumentNavigation(refreshTarget) : ""}
            toolDone();
          },
          retry: toolDone,
          retryMs: ${WORKSPACE_APP_RETRY_WAIT_MS},
        });
        const elapsedMs = performance.now() - started;
        (${revealWorkspaceAppObject.toString()})();
        const current = snapshot();
        const notes = [
          current.writePending ? ${JSON.stringify(WORKSPACE_APP_STALE_WRITE_NOTE)} : null,
          current.busy || current.pendingRequests ? ${JSON.stringify(WORKSPACE_APP_PARTIAL_NOTE)} : null,
        ].filter(Boolean);
        return { app: ${JSON.stringify(input.app)}, url: current.url, title: current.title, screen: current.screen, paneSettleOutcome: outcome, elapsedMs, ...(notes.length ? { note: notes.join(" ") } : {}) };
      })()`)) as WorkspaceAppPaneResult & {
        paneSettleOutcome: Exclude<PaneSettleOutcome, "error">;
        elapsedMs: number;
      };
      const { elapsedMs, ...pane } = result;
      recordSettle(pane.paneSettleOutcome, elapsedMs);
      const account = new URL(objectUrl).searchParams.get("account");
      if (
        account !== null &&
        "url" in pane &&
        new URL(pane.url).searchParams.get("account") !== account
      )
        return superseded();
      return isCurrentRefresh() ? { ...pane, ...settleTiming() } : superseded();
    } catch {
      if (!isCurrentRefresh()) return superseded();
      return fail(
        "navigation_failed",
        "The write succeeded; its mounted pane could not be refreshed.",
      );
    }
  }
  if (selected && effectiveWorkspaceAppMode() === "fullPage")
    return fail(
      "navigation_failed",
      "The app fills the window. Open chat before showing another view beside it.",
    );
  let target: string;
  try {
    target = resolveWorkspaceAppPath(entry.url, input.path);
  } catch {
    return fail("invalid_request", "That path is outside this app.");
  }
  retryPaneRead = () => readWorkspaceAppPane(input);
  reportWorkspaceAppError(null);
  if (
    selectedWorkspaceAppKey() !== shellAppKey(entry) ||
    currentWorkspaceAppMode() !== "panel" ||
    (input.show && input.path !== undefined && !input.toolDone)
  ) {
    if (
      !(await showWorkspaceAppBesideChat(
        entry,
        input.path === undefined ? undefined : target,
        isCurrentRead,
        recordSettle,
      ))
    )
      return isCurrentRead()
        ? fail("navigation_failed", "The app could not be shown. Retry opening it.")
        : superseded();
  }
  const selectedAtRead = selectionRequest;
  const navigationAtRead = appNavigationRequest;
  const guest = await waitForWorkspaceAppGuest(entry);
  if (!guest?.executeJavaScript)
    return fail("navigation_failed", "The visible app did not mount. Use Retry in the pane.");
  const isCurrentPane = () =>
    isCurrentRead() &&
    selectedAtRead === selectionRequest &&
    navigationAtRead === appNavigationRequest &&
    selectedWorkspaceAppKey() === shellAppKey(entry) &&
    selected?.url === entry.url &&
    guest === guestFor(entry);
  await workspaceAppCapabilitySettled(guest);
  if (!isCurrentPane()) return superseded();
  const snapshot = () =>
    guest.executeJavaScript!(
      `(${workspaceAppScreen.toString()})(${JSON.stringify(entry.url)}, ${WORKSPACE_APP_SCREEN_LIMIT}, ${JSON.stringify(input.expectedFields)})`,
    ) as Promise<ReturnType<typeof workspaceAppScreen>>;
  // Every wait below shares one budget, so a slow page never holds the agent's answer past it.
  const budgetMs = input.show ? WORKSPACE_APP_SHOW_SETTLE_MS : WORKSPACE_APP_LOAD_WAIT_MS;
  let budgetEnd = performance.now() + budgetMs;
  const remainingMs = () => Math.max(1, budgetEnd - performance.now());
  const settle = async (
    previousContent?: string,
    timeoutMs?: number,
    quietMs?: number,
    begin?: string,
    url?: string,
  ) => {
    if (!isCurrentPane()) throw new Error("A newer pane choice replaced this request.");
    const started = performance.now();
    const settled = await guest.executeJavaScript!(
      `(${waitForWorkspaceAppScreen.toString()})(() => (${workspaceAppScreen.toString()})(${JSON.stringify(entry.url)}, ${WORKSPACE_APP_SCREEN_LIMIT}, ${JSON.stringify(input.expectedFields)}), ${JSON.stringify(previousContent)}, ${JSON.stringify(Math.min(timeoutMs ?? 2500, remainingMs()))}, ${quietMs ?? 150}, ${input.toolDone !== undefined}, { url: ${JSON.stringify(url)}, writeId: ${JSON.stringify(input.writeId)}, begin: () => { ${begin ?? ""} } })`,
    );
    if (settled === "ack" || settled === "dom-settled" || settled === "timeout")
      recordSettle(settled, performance.now() - started);
    if (!isCurrentPane()) throw new Error("A newer pane choice replaced this request.");
  };
  try {
    await guest.executeJavaScript(
      `(${trackWorkspaceAppRequests.toString()})(${JSON.stringify(entry.url)})`,
    );
    let current = await snapshot();
    if (!current.signIn && !current.serverError && !belongsToDeployment(entry, current.url))
      return fail("navigation_failed", "The pane has not loaded the selected app version yet.");
    if (input.toolDone && input.path !== undefined) {
      target = preserveViewModeOnWrite(current.url, target, entry.url);
    }
    if (input.revealId && input.app === "calendar") {
      target = workspaceAppObjectUrl(
        input.path === undefined ? current.url : target,
        input.app,
        input.revealId,
      );
      input = { ...input, path: target };
    }
    if (input.path !== undefined)
      target = workspaceAppDestination(
        current.url,
        workspaceAppNavigationUrl(entry.url, current.url, target),
      );
    const account = new URL(input.path === undefined ? current.url : target).searchParams.get(
      "account",
    );
    const wrongAccount = () =>
      account !== null &&
      (new URL(current.url).searchParams.get("account") !== account ||
        new URL(guest.getURL?.() ?? current.url).searchParams.get("account") !== account);
    let recoveredByReload = false;
    if (brokenGuests.has(guest) || current.serverError) {
      const recoveryTarget =
        input.path !== undefined
          ? target
          : current.url.startsWith("http")
            ? current.url
            : entry.url;
      await reloadWorkspaceAppGuest(guest, recoveryTarget);
      await workspaceAppCapabilitySettled(guest, 4000);
      await guest.executeJavaScript(
        `(${trackWorkspaceAppRequests.toString()})(${JSON.stringify(entry.url)})`,
      );
      await settle();
      current = await snapshot();
      recoveredByReload = true;
      if (brokenGuests.has(guest) || current.serverError) {
        reportPaneReadError("The app server returned an error page. Retry opening it.");
        clearPaneErrorWhenRendered(guest, entry.url);
        return fail(
          "navigation_failed",
          "The visible pane shows a server error page after reloading. Retry opening it.",
        );
      }
    }
    if (input.toolDone && !recoveredByReload) {
      const previousContent = current.contentKey;
      const notify = `window.dispatchEvent(new CustomEvent("agent-native:tool-done", { detail: { tool: ${JSON.stringify(input.toolDone)}, writeId: ${JSON.stringify(input.writeId)}, completedSideEffect: true, isError: false } }));`;
      if (input.path === undefined || workspaceAppLocationMatches(target, current.url)) {
        await settle(previousContent, undefined, undefined, notify);
        current = await snapshot();
      } else {
        await guest.executeJavaScript(notify);
      }
    }
    if (current.signIn)
      return fail(
        "sign_in_required",
        "The visible app requires sign-in. No credentials were entered.",
      );
    let redirectNote: string | null = null;
    if (input.path !== undefined && !workspaceAppLocationMatches(target, current.url)) {
      const previous = current;
      if (input.app === "analytics" && input.search === undefined)
        await guest.executeJavaScript(
          `document.querySelector('[role="dialog"][aria-label="Search your workspace"]')?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`,
        );
      await settle(previous.contentKey, undefined, undefined, inDocumentNavigation(target), target);
      current = await snapshot();
      if (!workspaceAppLocationMatches(target, current.url)) {
        // The app's router redirected or rewrote the route. Its page is the answer; reloading would land there again.
        if (new URL(current.url).pathname !== new URL(target).pathname)
          redirectNote = `The app routed ${input.path} to ${current.url}.`;
        target = current.url;
      }
    }
    if (!isCurrentPane() || wrongAccount()) return superseded();
    if (input.search !== undefined) {
      if (input.app === "social") {
        // Social's filter menu opens on pointerdown; its search shortcut opens the field directly.
        await guest.executeJavaScript(
          'window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }))',
        );
        await settle();
      }
      const searched = await guest.executeJavaScript(
        input.app === "slides"
          ? `(${searchWorkspaceAppDecks.toString()})(${JSON.stringify(input.search)})`
          : `(${searchWorkspaceAppContent.toString()})(${JSON.stringify(input.search)}, ${JSON.stringify(entry.url)})`,
      );
      if (!searched) return fail("navigation_failed", "The app could not open its search view.");
      await settle(undefined, undefined, TYPED_SETTLE_QUIET_MS);
      current = await snapshot();
    }
    let interactionNote: string | null = null;
    if (input.click !== undefined || input.type !== undefined) {
      if (!isCurrentPane() || wrongAccount()) return superseded();
      const interaction = (await guest.executeJavaScript(
        `(${workspaceAppInteract.toString()})(${JSON.stringify(entry.url)}, ${JSON.stringify(input.click)}, ${JSON.stringify(input.type)})`,
      )) as Awaited<ReturnType<typeof workspaceAppInteract>>;
      if (!interaction.ok) return fail("invalid_request", interaction.message);
      interactionNote = "note" in interaction ? interaction.note : null;
      budgetEnd = performance.now() + budgetMs;
      await settle(
        undefined,
        undefined,
        input.type === undefined ? undefined : TYPED_SETTLE_QUIET_MS,
      );
      current = await snapshot();
    }
    if (current.signIn)
      return fail(
        "sign_in_required",
        "The visible app requires sign-in. No credentials were entered.",
      );
    if (
      current.pendingRequests ||
      current.busy ||
      current.writePending ||
      !current.contentKey ||
      current.screen.length < 60
    ) {
      await settle();
      current = await snapshot();
    }
    // A slow or throttled page is still loading, not failed: wait for content within a bounded budget.
    const loadDeadline = budgetEnd;
    const judge = () =>
      judgeWorkspaceAppRead(current, {
        selected: selectedWorkspaceAppKey() === shellAppKey(entry),
        locationMatches:
          input.path === undefined || workspaceAppLocationMatches(target, current.url),
        expired: performance.now() >= loadDeadline,
        ...(input.show ? { show: true } : {}),
      });
    let verdict = judge();
    while (
      verdict === "wait" &&
      !current.signIn &&
      !(input.path !== undefined && current.conversationUnavailable)
    ) {
      const mismatched =
        input.path !== undefined && !workspaceAppLocationMatches(target, current.url);
      await settle(
        mismatched ? current.contentKey : undefined,
        Math.max(1, loadDeadline - performance.now()),
      );
      current = await snapshot();
      verdict = judge();
    }
    if (current.signIn)
      return fail(
        "sign_in_required",
        "The visible app requires sign-in. No credentials were entered.",
      );
    if (input.path !== undefined && current.conversationUnavailable) {
      reportWorkspaceAppError(
        "The app could not load the selected conversation. Retry when its provider is available.",
      );
      return fail(
        "navigation_failed",
        "The selected conversation did not load. The visible pane shows the app's provider error; retry when available.",
      );
    }
    if (verdict !== "ready" && verdict !== "partial") {
      reportPaneReadError("The requested app page did not finish rendering. Retry opening it.");
      clearPaneErrorWhenRendered(guest, entry.url);
      return fail(
        "navigation_failed",
        "The requested page did not render in the visible pane. Retry opening it.",
      );
    }
    if (!isCurrentPane() || wrongAccount()) return superseded();
    if (input.toolDone) {
      await guest.executeJavaScript(`(${revealWorkspaceAppObject.toString()})()`);
      current = await snapshot();
    }
    clearWorkspaceAppPaneError();
    const notes = [
      current.writePending ? WORKSPACE_APP_STALE_WRITE_NOTE : null,
      current.truncated && input.app === "calendar" ? CALENDAR_TRUNCATED_NOTE : null,
      verdict === "partial" ? WORKSPACE_APP_PARTIAL_NOTE : null,
      redirectNote,
      interactionNote,
    ].filter((note) => note !== null);
    const context = (await guest.executeJavaScript(
      `(${workspaceAppContext.toString()})()`,
    )) as ReturnType<typeof workspaceAppContext>;
    if (
      !isCurrentPane() ||
      wrongAccount() ||
      !belongsToDeployment(entry, current.url) ||
      !belongsToDeployment(entry, guest.getURL?.() ?? current.url)
    )
      return superseded();
    return {
      app: input.app,
      url: current.url,
      title: current.title,
      screen: current.screen,
      paneSettleOutcome: settleOutcome ?? (verdict === "partial" ? "timeout" : "dom-settled"),
      ...settleTiming(),
      ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
      context,
    };
  } catch {
    if (!isCurrentPane()) return superseded();
    reportPaneReadError("The app could not be read. Retry opening it.");
    clearPaneErrorWhenRendered(guest, entry.url);
    return fail("navigation_failed", "The visible app could not be read. Retry opening it.");
  }
}

/** Opens an app and its own settings for a native request (first-run Voice setup). The
 * request is armed only for a committed selection and carries its generation, so a later open,
 * close or environment change expires it; failures go to the host error line, never silent. */
export async function openWorkspaceAppSettings(
  entry: ShellAppEntry,
  mode?: WorkspaceAppMode,
): Promise<boolean> {
  try {
    const committed = await openWorkspaceApp(entry, mode, { persist: false });
    const origin =
      committed === null ? null : workspaceAppSettingsRequestFor(committed, selectionRequest);
    if (origin === null) return false;
    settingsRequest = { ...origin, token: ++settingsRequestToken };
    notify();
    return true;
  } catch (cause) {
    setCacheError(
      cause instanceof Error ? cause.message : "This app's settings could not be opened.",
    );
    return false;
  }
}

/** A scoped retry may clear only the error reported by that source. */
export function reportWorkspaceAppError(message: string | null, source?: string): void {
  if (message === null && source !== undefined && source !== cacheErrorSource) return;
  setCacheError(message, source);
}

/**
 * Consumes the armed request exactly once. Called by the pane it targets (and by the pane's
 * expiry path), so no other mount can pick the same request up later.
 */
export function consumeWorkspaceAppSettingsRequest(token: number): void {
  if (settingsRequest?.token !== token) return;
  settingsRequest = null;
  notify();
}

/** The pending native settings request, if any. Consumed at most once by its target pane. */
export function useWorkspaceAppSettingsRequest() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => settingsRequest,
    () => null,
  );
}

/** Hide the app pane while retaining cached guests and their page state. */
export function hideWorkspaceApp() {
  pendingRestoredSelectionKey = null;
  nextSelectionRequest();
  setSelected(null);
}

/** Close a cached tab without switching away from the foreground app. */
export async function closeWorkspaceAppTab(entry: ShellAppEntry) {
  const key = shellAppKey(entry);
  if (selected && shellAppKey(selected) === key) {
    await closeWorkspaceApp();
    return selectedWorkspaceAppKey() !== key;
  }
  const cached = cachedApps.find((item) => shellAppKey(item.entry) === key);
  if (cached && !(await retireApp(cached))) {
    setCacheError(workspaceAppCloseBlockedMessage);
    return false;
  }
  return true;
}

export async function closeWorkspaceApp() {
  pendingRestoredSelectionKey = null;
  if (hasPerGuestClose()) {
    // Bump the request before the null guard so an explicit close/chat also
    // invalidates an older openWorkspaceApp still parked on makeRoom.
    const request = nextSelectionRequest();
    const current = selected;
    if (!current) {
      setSelected(null);
      return;
    }
    const cached = cachedApps.find((app) => shellAppKey(app.entry) === shellAppKey(current));
    if (!cached || !(await retireApp(cached)) || request !== selectionRequest) {
      if (request === selectionRequest) setCacheError(workspaceAppCloseBlockedMessage);
      return;
    }
    cachedApps = removeCachedApp(cachedApps, current);
    setSelected(null);
    notify();
    return;
  }
  const request = nextSelectionRequest();
  if (selected && (!(await allowLegacyAppClose()) || request !== selectionRequest)) return;
  setSelected(null);
}

/** Memory pressure closes only hidden guests, and only when they agree to close. */
export async function evictHiddenWorkspaceApps() {
  cancelAppPreload?.();
  for (const app of cachedApps) {
    const activeKey = selected ? shellAppKey(selected) : null;
    if (activeKey === shellAppKey(app.entry)) continue;
    await retireApp(app);
  }
}

subscribeWorkspaceApps(() => {
  // A preserved key for an app the catalog later revokes is intentionally left
  // in storage: lookup() rejects entries outside the live catalog on restore, so
  // deleting it here would add a dynamic restoration path for no security gain.
  if (selected) {
    const key = shellAppKey(selected);
    const entry = lookup(key);
    if (!entry) pendingRestoredSelectionKey = key;
    setSelected(entry, false);
  }
  cachedApps = cachedApps.map((app) => {
    if (app.environmentId !== undefined && app.environmentId !== cacheEnvironment) return app;
    const entry = lookup(shellAppKey(app.entry));
    return entry && entry.url !== app.entry.url ? { ...app, entry } : app;
  });
  notify();
  const restored = lookup(pendingRestoredSelectionKey);
  if (restored) {
    pendingRestoredSelectionKey = null;
    if (hasPerGuestClose()) cachedApps = touchCachedApp(cachedApps, restored, ++cacheClock);
    setSelected(restored);
  }
  // A temporarily unavailable catalog must not discard a guest's unsaved state.
  const allowed = new Set(workspaceAppLinkEntries().map(shellAppKey));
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

/** A snapshot of the selected guest, never a workspace chosen by an external caller. */
export function activeWorkspaceNotes(environmentId: string) {
  const guest = selectedGuest();
  if (
    !selected ||
    selected.appId !== "notes" ||
    cacheEnvironment !== environmentId ||
    !guest ||
    brokenGuests.has(guest) ||
    guest.closest("[inert]") ||
    !guest.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
    !peekWorkspaceAppView()
  )
    return;
  const appId = workspaceRpcAppId(selected);
  const account = getWorkspaceAccount(new URL(selected.url).origin);
  if (!appId.startsWith("ws-") || account === null || !lookup(shellAppKey(selected))) return;
  return {
    appId,
    environmentId,
    selection: performance.timeOrigin + ":" + selectionRequest,
    ...(account === undefined ? {} : { account }),
  };
}

export function selectedWorkspaceAppKey(): string | null {
  return selected ? shellAppKey(selected) : null;
}

function afterPaint(run: () => void): () => void {
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(run);
  });
  return () => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
}

function after(run: () => void, ms: number): () => void {
  const id = window.setTimeout(run, ms);
  return () => window.clearTimeout(id);
}

const chromeClickArm = createChromeClickArm(after);

// A global shortcut selects the app just like a tab click, without a DOM click event.
export const focusWorkspaceAppFromShortcut = chromeClickArm.arm;

/** Whether an app pane is on screen, so keyboard focus belongs to its webview rather than the shell. */
export function workspaceAppHoldsKeyboard(): boolean {
  return (
    typeof document !== "undefined" &&
    document.querySelector("[data-workspace-app]:not([inert]) webview") !== null
  );
}

function useWorkspaceAppKeyboardFocus(
  guestRef: React.RefObject<HTMLElement | null>,
  partition: string | undefined,
  shown: boolean,
) {
  useEffect(() => {
    const guest = guestRef.current;
    if (!guest || !partition || !shown) return;
    return keepAppKeyboardFocus(guest, {
      doc: document,
      win: window,
      afterPaint,
      arm: chromeClickArm,
    });
  }, [guestRef, partition, shown]);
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
    const ready = () => {
      register();
      if (guestFor(entry) !== guest) return;
      for (const listener of guestReadyListeners) listener(entry);
    };
    register();
    guest.addEventListener("dom-ready", ready);
    guest.addEventListener("did-navigate", register);
    return () => {
      guest.removeEventListener("dom-ready", ready);
      guest.removeEventListener("did-navigate", register);
    };
  }, [entry, guestRef, partition]);
}

export type WorkspaceAppLoadState = "pending" | "painted" | "error";

export function WorkspaceAppSurface({
  entry,
  environmentId,
  getConfig,
  mode = "fullPage",
  active = true,
  staged = false,
  prewarmed = false,
  visible = true,
  appSettings,
  appHeaderMenu,
  starterMods,
  onLoadStateChange,
  showHeader = true,
  setupPath,
  onAppNavigation,
}: {
  entry: ShellAppEntry;
  mode?: WorkspaceAppMode;
  active?: boolean;
  /** Selected but still loading behind the app on screen: it may paint and probe, but stays inert until swapped in. */
  staged?: boolean;
  /** A pinned guest can confirm its first paint while transparent. */
  prewarmed?: boolean;
  /** Setup supplies its own controls instead of workspace chat and close. */
  showHeader?: boolean;
  /** An app-relative setup page opens without restoring or replacing the last workspace view. */
  setupPath?: string | undefined;
  /** Committed same-origin main-frame documents. Never forward query strings or fragments. */
  onAppNavigation?: ((pathname: string) => void) | undefined;
  /** Reports whether this app has painted, failed, or is still loading, so the host can swap it in once it is ready. */
  onLoadStateChange?: ((appKey: string, state: WorkspaceAppLoadState) => void) | undefined;
  /** The host is on screen (not hidden behind a modal route). Guest webviews stay mounted either way. */
  visible?: boolean;
  environmentId: EnvironmentId | null;
  getConfig: (environmentId: EnvironmentId, profileId: string) => Promise<{ partition: string }>;
  /** The app's own native settings, rendered inside its pane. Null when the app has none. */
  appSettings?: ((entry: ShellAppEntry) => ReactNode) | undefined;
  /** The header's More menu, which the host draws because its menu primitive lives there. */
  appHeaderMenu?: WorkspaceAppHeaderMenu | undefined;
  starterMods?: Readonly<Record<string, readonly string[]>> | undefined;
}) {
  const tooltip = useContext(WorkspaceAppTooltipContext);
  const appSettingsContent = appSettings?.(entry) ?? null;
  // A request-opened panel carries the selection generation it opened at, so a later open,
  // close or environment change expires it by derivation; a deliberate gear toggle survives.
  // Hidden or deactivated panes unmount settings (the Voice settings hold a setup lease), and a
  // request-opened panel is ended for good when its app is left, so a cached pane cannot revive it.
  const settingsRequest = useWorkspaceAppSettingsRequest();
  const [settingsState, setSettingsState] = useState<{
    readonly open: boolean;
    readonly generation: number | null;
  }>(() => {
    try {
      return {
        open: layoutStorage.getItem(`agent-native.app-settings:${shellAppKey(entry)}`) === "true",
        generation: null,
      };
    } catch {
      return { open: false, generation: null };
    }
  });
  const settingsOpen =
    settingsState.open &&
    (settingsState.generation === null || settingsState.generation === selectionRequest);
  const [connectingKey, setConnectingKey] = useState<string | null>(null);
  const [seenActive, setSeenActive] = useState(active);
  const [seenVisible, setSeenVisible] = useState(visible);
  if (seenActive !== active || seenVisible !== visible) {
    const left = (seenActive && !active) || (seenVisible && !visible);
    if (left) setConnectingKey(null);
    setSeenActive(active);
    setSeenVisible(visible);
    // Adjusted during render so the reset lands in the same commit as the deactivation.
    if (left && settingsState.generation !== null)
      setSettingsState({ open: false, generation: null });
  }
  const consumedSettingsToken = useRef<number | null>(null);
  useEffect(() => {
    const request = settingsRequest;
    if (!request || consumedSettingsToken.current === request.token) return;
    if (!active || !visible || entry.appId !== request.appId) return;
    consumedSettingsToken.current = request.token;
    consumeWorkspaceAppSettingsRequest(request.token);
    if (request.generation !== selectionRequest || appSettingsContent === null) return;
    // oxlint-disable-next-line react/set-state-in-effect -- one-shot consumption of a native request; the pane must record the generation it opened at so leaving the app can end it.
    setSettingsState({ open: true, generation: request.generation });
  }, [settingsRequest, active, visible, entry.appId, appSettingsContent]);
  const settingsMounted = active && visible && settingsOpen && appSettingsContent !== null;
  const guestRef = useRef<HTMLElement | null>(null);
  const loadedEntryUrl = useRef(entry.url);
  const shownRef = useRef(active && visible);
  const canProbePaint = prewarmed || ((active || staged) && visible);
  const probeAllowedRef = useRef(canProbePaint);
  const resumePaintProbe = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    shownRef.current = active && visible;
    probeAllowedRef.current = canProbePaint;
    if (probeAllowedRef.current) resumePaintProbe.current?.();
  }, [active, visible, canProbePaint]);
  const [viewError, setViewError] = useState<{
    key: string;
    message: string;
    canRetry?: boolean;
    crashed?: boolean;
  } | null>(null);
  const [result, setResult] = useState<{
    key: string;
    partition?: string;
    error?: string;
  } | null>(null);
  const appKey = shellAppKey(entry);
  const surfaceCacheKey = JSON.stringify([
    environmentId,
    appKey,
    window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  ]);
  const key = JSON.stringify([environmentId, appKey]);
  // A freshly surfaced guest stays pending until the guest confirms an actual
  // first paint (dom-ready/did-finish-load only start the probe). Tracking the
  // ready key, not a boolean, means a retained guest switching away and back
  // keeps its ready key and never replays the overlay.
  const [readyKey, setReadyKey] = useState<string | null>(null);
  // Readiness as a ref so window event handlers created once per guest can tell
  // whether the guest is already interactive without re-binding listeners.
  const readyKeyRef = useRef<string | null>(null);
  // Once a guest has painted, later navigations (link clicks, OAuth redirects) keep its page on screen behind a thin
  // progress bar; only a guest that has never painted, or one being retried, gets the blocking overlay.
  const [paintedKey, setPaintedKey] = useState<string | null>(null);
  const paintedKeyRef = useRef<string | null>(null);
  // Adopt the guest's canvas colour whenever an already-painted guest takes the screen (staged reveal or cached switch).
  const wasShownRef = useRef(active && !staged && visible);
  useLayoutEffect(() => {
    const nowShown = active && !staged && visible;
    const becameShown = !wasShownRef.current && nowShown;
    wasShownRef.current = nowShown;
    const guest = guestRef.current;
    if (becameShown && guest && paintedKeyRef.current !== null) {
      const cached = cachedGuestSurface(surfaceCacheKey);
      if (cached) applyGuestSurface(cached, document.documentElement);
      void adoptGuestSurface(guest as SurfaceGuest, undefined, surfaceCacheKey);
    }
  }, [active, staged, visible, surfaceCacheKey]);
  // A retry, navigation, or unmount bumps the attempt so a late paint or
  // rejection from the previous document cannot clear the next one.
  const attemptRef = useRef(0);
  const probeInFlightRef = useRef<number | null>(null);
  // The page the last Retry reloaded, so a second Retry on the same failing page can leave it.
  const retriedUrlRef = useRef<string | null>(null);
  // Close-veto and blocked-navigation notices on a ready guest are non-blocking
  // and dismissible, so they never cover the guest's own save controls.
  const [warning, setWarning] = useState<{
    key: string;
    message: string;
  } | null>(null);
  // A provider sign-in (Google, and anything else the auth policy allows) takes
  // the guest off the app's own origin. The pane then has no way back on its own,
  // so it names the host and offers one.
  const [foreignSignInKey, setForeignSignInKey] = useState<string | null>(null);
  const [captureNavRevision, setCaptureNavRevision] = useState(0);
  // The effect cleanup cancels the latest request, including a manual Retry,
  // so a late response cannot replace the next app or environment session.
  const cancelConfig = useRef<() => void>(() => {});
  // The bridge creates the protected session before Electron attaches the guest.
  const loadConfig = useCallback(() => {
    cancelConfig.current();
    if (!environmentId) return () => {};
    let cancelled = false;
    cancelConfig.current = () => {
      cancelled = true;
    };
    // Session synchronization and partition setup use independent IPC paths. Start
    // both together so a cold app does not pay for two renderer/main round trips.
    void Promise.all([syncHostedWorkspaces(), getConfig(environmentId, entry.profileId)])
      .then(([, config]) => config)
      .then(
        (config) => {
          if (!config.partition.startsWith("persist:t3code-preview-agent-native-app-")) {
            if (!cancelled) setResult({ key, error: "Invalid app session partition." });
            return;
          }
          if (!cancelled) setResult({ key, partition: config.partition });
        },
        () => {
          if (!cancelled) setResult({ key, error: `Unable to open ${entry.displayName}.` });
        },
      );
    return () => cancelConfig.current();
  }, [environmentId, entry.profileId, entry.displayName, getConfig, key]);
  useEffect(() => loadConfig(), [loadConfig]);
  const current = result?.key === key ? result : null;
  const catalogId = entry.workspaceId === LABS_WORKSPACE_ID ? entry.catalogId : undefined;
  const activeMods = catalogId ? starterMods?.[catalogId] : undefined;
  useEffect(() => {
    const guest = guestRef.current as WorkspaceAppGuest | null;
    if (!current?.partition || !guest?.executeJavaScript || !catalogId || !activeMods) return;
    const basePath = `/${catalogId}`;
    const apply = () => {
      void guest
        .executeJavaScript?.(`(() => {
        if (location.origin !== ${JSON.stringify(LABS_ORIGIN)}) return;
        const basePath = ${JSON.stringify(basePath)};
        if (location.pathname !== basePath && !location.pathname.startsWith(basePath + "/")) return;
        window.__agentNativeStarterMods = ${JSON.stringify(activeMods)};
        window.dispatchEvent(new Event("agent-native:starter-mods"));
      })()`)
        .catch((error: unknown) => {
          setWarning({
            key,
            message: error instanceof Error ? error.message : String(error),
          });
        });
    };
    guest.addEventListener("dom-ready", apply);
    try {
      if (guest.getURL?.()) apply();
    } catch {
      // The guest is attaching. dom-ready applies the settings once it has a document.
    }
    return () => guest.removeEventListener("dom-ready", apply);
  }, [activeMods, catalogId, current?.partition, key]);
  const userCss = useAppUserStyle(appKey).css;
  useEffect(() => {
    const guest = guestRef.current as WorkspaceAppGuest | null;
    if (!current?.partition || !guest?.insertCSS || !userCss) return;
    let inserted: Promise<string> | null = null;
    const clear = () => {
      const previous = inserted;
      inserted = null;
      void previous?.then((id) => guest.removeInsertedCSS?.(id)).catch(() => undefined);
    };
    const apply = () => {
      clear();
      try {
        if (!appUserStyleAppliesTo(guest.getURL?.() ?? "", entry.url)) return;
      } catch {
        return;
      }
      inserted = guest.insertCSS?.(userCss) ?? null;
      inserted?.catch(() => {
        inserted = null;
      });
    };
    const events = ["dom-ready", "did-navigate", "did-navigate-in-page"] as const;
    for (const event of events) guest.addEventListener(event, apply);
    apply();
    return () => {
      for (const event of events) guest.removeEventListener(event, apply);
      clear();
    };
  }, [current?.partition, entry.url, userCss]);
  useRegisterGuest(entry, guestRef, current?.partition);
  useWorkspaceAppUiCapability(entry.url, guestRef, current?.partition, active && visible);
  useWorkspaceAppSurfaceVisibility(guestRef, current?.partition, active && visible);
  useLayoutEffect(() => {
    const guest = guestRef.current as WorkspaceAppGuest | null;
    if (!active || !visible || !current?.partition || !guest) return;
    const onNavigate = (event: Event) => {
      if ((event as Event & { isMainFrame?: boolean }).isMainFrame === false) return;
      publishHighlightedText(appKey, workspaceRpcAppId(entry), entry.displayName, "");
      setCaptureNavRevision((n) => n + 1);
    };
    guest.addEventListener("did-navigate", onNavigate);
    guest.addEventListener("did-navigate-in-page", onNavigate);
    return () => {
      guest.removeEventListener("did-navigate", onNavigate);
      guest.removeEventListener("did-navigate-in-page", onNavigate);
    };
  }, [active, visible, current?.partition, appKey, entry]);
  useLayoutEffect(() => {
    if (!active || !visible) return;
    if (settingsMounted || foreignSignInKey === key) {
      return registerAppCaptureTarget({
        key: appKey,
        appId: entry.appId,
        appName: entry.displayName,
        kind: "unsupported",
        token: `${appKey}:blocked:${settingsMounted ? "settings" : "signin"}`,
        unsupportedReason: "Sign-in and settings screens cannot be captured.",
      });
    }
    if (!current?.partition) return;
    return registerAppCaptureTarget({
      key: appKey,
      appId: entry.appId,
      appName: entry.displayName,
      kind: "workspace-webview",
      routeKind: "hosted",
      token: `${appKey}:${readyKey ?? "loading"}:${captureNavRevision}`,
      getGuestWebContentsId: () => {
        try {
          const guest = guestRef.current as
            | (HTMLElement & { getWebContentsId?: () => number })
            | null;
          return guest?.getWebContentsId?.() ?? null;
        } catch {
          return null;
        }
      },
      getUrl: () => {
        try {
          const guest = guestRef.current as WorkspaceAppGuest | null;
          return guest?.getURL?.() || entry.url;
        } catch {
          return entry.url;
        }
      },
    });
  }, [
    active,
    visible,
    settingsMounted,
    foreignSignInKey,
    key,
    appKey,
    entry.appId,
    entry.displayName,
    entry.url,
    current?.partition,
    readyKey,
    captureNavRevision,
  ]);
  useLayoutEffect(() => {
    const guest = guestRef.current as WorkspaceAppGuest | null;
    if (!active || !visible || !current?.partition || !guest?.getURL || !guest.executeJavaScript)
      return;
    if (settingsMounted || foreignSignInKey === key) return;
    const updateHighlight = (text: string, suspend = false) =>
      publishHighlightedText(
        appKey,
        workspaceRpcAppId(entry),
        entry.displayName,
        text,
        suspend ? { suspend: true } : undefined,
      );
    return attachLivePaneView(
      guest as Parameters<typeof attachLivePaneView>[0],
      entry.url,
      "() => (" + workspaceAppScreen.toString() + ")(" + JSON.stringify(entry.url) + ", 4500)",
      "() => " + VIEW_SELECTION_SCRIPT,
      ({ highlight, ...view }) => {
        liveWorkspaceViews.set(guest, view);
        updateHighlight(highlight);
      },
      (reason) => {
        liveWorkspaceViews.delete(guest);
        updateHighlight("", reason === "attach" || reason === "detach");
      },
    );
  }, [entry, appKey, current?.partition, active, visible, settingsMounted, foreignSignInKey, key]);

  useLayoutEffect(() => {
    const guest = guestRef.current as
      | (HTMLElement & {
          getURL?: () => string;
          executeJavaScript?: (code: string) => Promise<unknown>;
        })
      | null;
    if (!current?.partition || !guest?.getURL || !guest.executeJavaScript) return;
    let target: ReturnType<typeof workspaceAppChatTarget> = null;
    const mentionAppId =
      entry.workspaceId === LABS_WORKSPACE_ID &&
      URL.parse(entry.url)?.origin === LABS_ORIGIN &&
      (catalogId === "content-2" || catalogId === "slack-2" || catalogId === "merge-2")
        ? catalogId
        : null;
    const activeMentionTarget = () => {
      if (!active || !visible || !mentionAppId) return null;
      const page = URL.parse(guest.getURL?.() ?? "");
      if (
        !page ||
        (page.pathname !== `/${mentionAppId}` && !page.pathname.startsWith(`/${mentionAppId}/`))
      )
        return null;
      return workspaceAppAssistantMentions(environmentId);
    };
    return attachWorkspaceAppChatBridge(
      guest as Parameters<typeof attachWorkspaceAppChatBridge>[0],
      {
        baseUrl: entry.url,
        selection: (value) => {
          if (active && visible)
            publishAppSelection(appKey, workspaceRpcAppId(entry), entry.displayName, value);
        },
        deliver: async (request) => {
          if (!active || !visible) return false;
          target = workspaceAppChatTarget(environmentId);
          if (!target) return false;
          if (request.reveal) revealWorkspaceAppChat();
          return target.deliver(request);
        },
        subscribeRunning: (listener) => target?.subscribeRunning(listener) ?? (() => {}),
        assistantMentions: mentionAppId
          ? {
              roster: () => activeMentionTarget()?.assistants ?? [],
              subscribe: subscribeWorkspaceAppAssistantMentions,
              deliver: async (mention) =>
                (await activeMentionTarget()?.deliver(mentionAppId, key, mention)) ?? false,
            }
          : undefined,
      },
    );
  }, [entry, catalogId, appKey, key, environmentId, current?.partition, active, visible]);
  const entryUrl = entry.url;
  const reportAppNavigation = useEffectEvent((path: string) => onAppNavigation?.(path));
  const guestDisplayName = useEffectEvent(() => entry.displayName);
  const guestAppKey = useEffectEvent(() => appKey);
  const guestSurfaceCacheKey = useEffectEvent(() => surfaceCacheKey);
  const rememberGuestPage = useEffectEvent((url: string) => {
    if (setupPath === undefined) rememberWorkspaceAppPage(entry, url);
  });
  const guestColdStartUrl = useEffectEvent(() => {
    if (setupPath !== undefined) return { url: resolveWorkspaceAppPath(entry.url, setupPath) };
    const explicit = initialAppUrls.get(appKey);
    initialAppUrls.delete(appKey);
    if (explicit) return { url: urlOnDeployment(explicit, entry.url) };
    const url = coldStartUrl(entry);
    if (entry.catalogId === "design") {
      const base = new URL(entry.url).pathname.replace(/\/$/, "");
      const path = new URL(url).pathname.slice(base.length);
      if (/^\/(design|visual-edit)\/[^/]+\/?$/.test(path)) {
        return { url, home: resolveWorkspaceAppPath(entry.url, "/home") };
      }
    }
    return { url };
  });
  // Rebinding these listeners discards an in-flight paint and its load events.
  useLayoutEffect(() => {
    const guest = guestRef.current;
    if (!guest || !current?.partition) return;
    const webviewId = () => {
      try {
        return (guest as HTMLElement & { getWebContentsId?: () => number }).getWebContentsId?.();
      } catch {
        return undefined;
      }
    };
    const guestUrl = () => {
      const getUrl = (guest as HTMLElement & { getURL?: () => string }).getURL;
      if (typeof getUrl === "function") {
        try {
          return getUrl.call(guest);
        } catch {
          return "";
        }
      }
      return guest.getAttribute("src") ?? "";
    };
    // Electron can emit dom-ready for the placeholder about:blank or for the
    // chrome-error error document before/after a failed load; neither is evidence
    // the requested page is ready.
    const isPlaceholder = (url: string) =>
      url === "" || url.startsWith("about:") || url.startsWith("chrome-error:");
    const { url: initialUrl, home } = guestColdStartUrl();
    let restoreHome = guest.getAttribute("src") ? undefined : home;
    // DOM readiness only starts the probe: a real document can report ready and
    // still never paint. The probe is the only thing that clears the overlay, and
    // it must never clear a latched failure.
    let disposed = false;
    const isCurrentAttempt = (id: number) =>
      !disposed &&
      guestRef.current === guest &&
      attemptRef.current === id &&
      !isPlaceholder(guestUrl());
    const invalidateAttempt = () => {
      attemptRef.current += 1;
      probeInFlightRef.current = null;
    };
    // A cross-document navigation replaces the painted document, so the ready
    // flag must fall back to the loading overlay until the new document paints.
    const clearReady = () => {
      if (readyKeyRef.current !== key) return;
      readyKeyRef.current = null;
      setReadyKey((ready) => (ready === key ? null : ready));
    };
    const startProbe = () => {
      if (!probeAllowedRef.current) return;
      if (
        disposed ||
        readyKeyRef.current === key ||
        brokenGuests.has(guest) ||
        isPlaceholder(guestUrl())
      )
        return;
      if (probeInFlightRef.current === attemptRef.current) return;
      const id = ++attemptRef.current;
      probeInFlightRef.current = id;
      // <webview>.executeJavaScript waits for the page to stop loading, so a painted page whose
      // load never finishes would stay covered. The Desktop host can ask the frame directly.
      const awaitPaint = desktopNative()?.awaitWorkspaceAppFirstPaint;
      const guestId = webviewId();
      const paintGuest: FirstPaintGuest =
        awaitPaint && guestId !== undefined
          ? { executeJavaScript: () => awaitPaint(guestId) }
          : (guest as FirstPaintGuest);
      void probeGuestFirstPaint(paintGuest, {
        timeoutMs: FIRST_PAINT_TIMEOUT_MS,
        isCurrent: () => isCurrentAttempt(id),
      }).then((status) => {
        if (!isCurrentAttempt(id)) return;
        probeInFlightRef.current = null;
        if (status === "painted") {
          readyKeyRef.current = key;
          retriedUrlRef.current = null;
          setReadyKey((ready) => (ready === key ? ready : key));
          setViewError((error) => (error?.key === key ? null : error));
          paintedKeyRef.current = key;
          setPaintedKey((painted) => (painted === key ? painted : key));
          // The shell adopts the guest's own canvas colour so the frame equals the app beside it. A guest can still
          // repaint after it reports readiness (a sign-in page paints white first, then its own dark theme), so re-read
          // a bounded number of times and keep whichever colour the guest actually settles on.
          if (shownRef.current)
            void adoptGuestSurface(guest as SurfaceGuest, undefined, guestSurfaceCacheKey());
          for (let attempt = 1; attempt <= SURFACE_REFRESH_ATTEMPTS; attempt += 1) {
            window.setTimeout(() => {
              if (!isCurrentAttempt(id) || disposed || !shownRef.current) return;
              void adoptGuestSurface(guest as SurfaceGuest, undefined, guestSurfaceCacheKey());
            }, attempt * SURFACE_REFRESH_MS);
          }
          return;
        }
        if (status === "stale") return;
        setViewError({
          key,
          message:
            status === "unsupported"
              ? `Unable to confirm ${guestDisplayName()} finished loading.`
              : `Unable to load ${guestDisplayName()}.`,
          canRetry: true,
        });
      });
    };
    let documentLoaded = false;
    const ready = () => {
      documentLoaded = true;
      startProbe();
      if (restoreHome && guestUrl() === initialUrl) {
        const home = restoreHome;
        restoreHome = undefined;
        void (guest as PaneErrorGuest)
          .executeJavaScript?.(
            `(${recoverMissingDesign.toString()})(${JSON.stringify(initialUrl)}, ${JSON.stringify(home)})`,
          )
          .catch(() => {});
      }
      // Count reads from the first one, so a view the app navigates to itself is waited for.
      void (guest as PaneErrorGuest)
        .executeJavaScript?.(
          `(${trackWorkspaceAppRequests.toString()})(${JSON.stringify(entryUrl)})`,
        )
        .catch(() => {});
      void clearWorkspaceAppPaneErrorIfRendered(guest as PaneErrorGuest, entryUrl);
    };
    resumePaintProbe.current = () => {
      if (documentLoaded) startProbe();
    };
    const failed = (event: Event) => {
      const details = event as Event & {
        isMainFrame?: boolean;
        errorCode?: number;
      };
      if (!details.isMainFrame || details.errorCode === -3) return;
      brokenGuests.add(guest);
      invalidateAttempt();
      // Latch the failure for this attempt; an error document's follow-up
      // dom-ready/did-finish-load must not clear it.
      setViewError({
        key,
        message: `Unable to load ${guestDisplayName()}.`,
        canRetry: true,
      });
    };
    // Cancelled loads may leave the painted document without another dom-ready.
    // Probe it instead of treating ERR_ABORTED as readiness; the attempt fence
    // rejects results superseded by a later navigation.
    const stoppedLoading = ready;
    const navigationStarted = (event: Event) => {
      const details = event as Event & {
        url?: string;
        isMainFrame?: boolean;
        isInPlace?: boolean;
      };
      // Only a main-frame cross-document navigation replaces the painted
      // document. Same-document (isInPlace) and subframe loads leave it on
      // screen, so they must not replay the loading overlay.
      if (details.isMainFrame !== true || details.isInPlace) return;
      if (isPlaceholder(details.url ?? "")) return;
      documentLoaded = false;
      invalidateAttempt();
      clearReady();
    };
    const navigated = (event: Event) => {
      const details = event as Event & {
        url?: string;
        httpResponseCode?: number;
      };
      const url = details.url ?? "";
      // A user navigation only proves recovery when it lands on a real document
      // with a non-error response. An HTTP >= 400 page may be the app's own SPA
      // error screen, so it is not treated as success.
      if (isPlaceholder(url)) return;
      if (typeof details.httpResponseCode === "number" && details.httpResponseCode >= 400) {
        if (details.httpResponseCode >= 500) {
          brokenGuests.add(guest);
          invalidateAttempt();
          clearReady();
          setViewError({
            key,
            message: `Unable to load ${guestDisplayName()}.`,
            canRetry: true,
          });
        }
        return;
      }
      brokenGuests.delete(guest);
      crashedGuests.delete(guest);
      // A committed navigation is a new document: the previous probe's paint no
      // longer describes what is on screen, so it must not reveal the overlay.
      // Reset here too, in case a start event was missed or a probe resolved
      // between start and commit.
      invalidateAttempt();
      clearReady();
      setViewError((error) => (error?.key === key ? null : error));
      setWarning((currentWarning) => (currentWarning?.key === key ? null : currentWarning));
      const page = URL.parse(url);
      const appOrigin = URL.parse(entryUrl)?.origin;
      // Electron's webview did-navigate can omit the HTTP status.
      const status = details.httpResponseCode ?? 200;
      if (page && page.origin === appOrigin && status >= 200 && status < 300) {
        reportAppNavigation(page.pathname);
      }
      const leftApp =
        page?.protocol === "https:" && appOrigin !== undefined && page.origin !== appOrigin;
      setForeignSignInKey((current) => {
        if (leftApp) return key;
        return current === key ? null : current;
      });
      // DOM readiness may never arrive, so the host's paint check starts at commit.
      if (desktopNative()?.awaitWorkspaceAppFirstPaint) {
        documentLoaded = true;
        startProbe();
      }
    };
    const connecting = (event: Event) => {
      const detail = (event as CustomEvent<{ guestId: number; active: boolean }>).detail;
      if (detail?.guestId !== webviewId()) return;
      if (detail.active) setWarning(null);
      setConnectingKey(detail.active ? key : null);
    };
    const blocked = (event: Event) => {
      const detail = (event as CustomEvent<{ guestId?: number; kind?: string; host?: string }>)
        .detail;
      if (detail?.guestId !== webviewId()) return;
      const message =
        detail.kind === "timeout"
          ? "Sign-in timed out. Try again."
          : detail.kind === "provider-error"
            ? "Sign-in didn’t finish. Try connecting again."
            : detail.kind === "preparation"
              ? "Unable to prepare app sign-in. Reload the app."
              : detail.host
                ? `Sign-in stopped at ${detail.host}, which the app doesn't allow yet.`
                : "App navigation blocked. Try signing in again.";
      // A guest that already reported readiness keeps running: warn without a
      // full overlay so its own content and controls stay reachable.
      if (readyKeyRef.current === key || paintedKeyRef.current === key) {
        setWarning({ key, message });
        return;
      }
      setViewError({ key, message, canRetry: true });
    };
    const closeBlocked = (event: Event) => {
      const detail = (event as CustomEvent<{ guestId: number }>).detail;
      if (detail?.guestId !== webviewId()) return;
      // A veto may have different causes, so report only that the guest remains open.
      setWarning({
        key,
        message: workspaceAppCloseBlockedMessage,
      });
    };
    // A crashed renderer never answers script, so recovery only reloads: no probe waits on it.
    let lastCrashAt = Number.NEGATIVE_INFINITY;
    const crashedAppKey = guestAppKey();
    const crashed = () => {
      setConnectingKey(null);
      brokenGuests.add(guest);
      crashedGuests.add(guest);
      crashedByApp.set(crashedAppKey, guest);
      invalidateAttempt();
      documentLoaded = false;
      clearReady();
      const now = Date.now();
      const looping = now - lastCrashAt < CRASH_RELOAD_COOLDOWN_MS;
      lastCrashAt = now;
      if (!looping) {
        try {
          guestReloaders.get(guest)?.();
          return;
        } catch {
          // Fall through to the Retry overlay.
        }
      }
      setViewError({
        key,
        message: `${guestDisplayName()} stopped unexpectedly.`,
        canRetry: true,
        crashed: true,
      });
    };
    guest.addEventListener("render-process-gone", crashed);
    guest.addEventListener("dom-ready", ready);
    guest.addEventListener("did-finish-load", ready);
    guest.addEventListener("did-fail-load", failed);
    guest.addEventListener("did-start-navigation", navigationStarted);
    guest.addEventListener("did-stop-loading", stoppedLoading);
    const rememberPage = (event: Event) => {
      const details = event as Event & {
        url?: string;
        isMainFrame?: boolean;
        httpResponseCode?: number;
      };
      if (details.isMainFrame === false || isPlaceholder(details.url ?? "")) return;
      if (details.url !== initialUrl) restoreHome = undefined;
      if ((details.httpResponseCode ?? 200) >= 400) return;
      rememberGuestPage(details.url ?? "");
    };
    const navigatedInPage = (event: Event) => {
      rememberPage(event);
      if ((event as Event & { isMainFrame?: boolean }).isMainFrame !== false && documentLoaded)
        startProbe();
    };
    guest.addEventListener("did-navigate", rememberPage);
    guest.addEventListener("did-navigate-in-page", navigatedInPage);
    guest.addEventListener("did-navigate", navigated);
    window.addEventListener("agent-native-app-connecting", connecting);
    window.addEventListener("agent-native-app-navigation-error", blocked);
    window.addEventListener("agent-native-app-close-blocked", closeBlocked);
    // Release the guest to navigate only after the listeners exist, so a fast
    // dom-ready cannot land before the readiness handler is registered.
    const deploymentChanged = loadedEntryUrl.current !== entryUrl;
    loadedEntryUrl.current = entryUrl;
    const pageOf = () => {
      // Electron throws from getURL() until the guest has reached dom-ready.
      try {
        return (guest as HTMLElement & { getURL?: () => string }).getURL?.() || undefined;
      } catch {
        return undefined;
      }
    };
    let moveWhenReady: (() => void) | undefined;
    if (!guest.getAttribute("src")) guest.setAttribute("src", initialUrl);
    else if (deploymentChanged) {
      const page = pageOf();
      // Electron drops a src change made while the first load is still attaching.
      if (page) guest.setAttribute("src", urlOnDeployment(page, entryUrl));
      else {
        moveWhenReady = () => guest.setAttribute("src", urlOnDeployment(pageOf(), entryUrl));
        guest.addEventListener("dom-ready", moveWhenReady, { once: true });
      }
    }
    return () => {
      setConnectingKey(null);
      if (moveWhenReady) guest.removeEventListener("dom-ready", moveWhenReady);
      resumePaintProbe.current = null;
      disposed = true;
      invalidateAttempt();
      guest.removeEventListener("render-process-gone", crashed);
      if (crashedByApp.get(crashedAppKey) === guest) crashedByApp.delete(crashedAppKey);
      guest.removeEventListener("dom-ready", ready);
      guest.removeEventListener("did-finish-load", ready);
      guest.removeEventListener("did-fail-load", failed);
      guest.removeEventListener("did-start-navigation", navigationStarted);
      guest.removeEventListener("did-stop-loading", stoppedLoading);
      guest.removeEventListener("did-navigate", rememberPage);
      guest.removeEventListener("did-navigate-in-page", navigatedInPage);
      guest.removeEventListener("did-navigate", navigated);
      window.removeEventListener("agent-native-app-connecting", connecting);
      window.removeEventListener("agent-native-app-navigation-error", blocked);
      window.removeEventListener("agent-native-app-close-blocked", closeBlocked);
    };
  }, [key, current?.partition, entryUrl]);
  // Returning means loading the app's own entry again: the provider page is not a
  // document the app can navigate back through on its own. Prefer the webview's own
  // loadURL, because setting src to the value it already holds need not navigate.
  const backToApp = useCallback(() => {
    const guest = guestRef.current;
    setForeignSignInKey((current) => (current === key ? null : current));
    setWarning((current) => (current?.key === key ? null : current));
    setViewError((error) => (error?.key === key ? null : error));
    if (!guest) return;
    brokenGuests.delete(guest);
    crashedGuests.delete(guest);
    const loadURL = (guest as HTMLElement & { loadURL?: (url: string) => void }).loadURL;
    if (typeof loadURL === "function") {
      try {
        loadURL.call(guest, entry.url);
        return;
      } catch {
        // Fall through to the src attribute below.
      }
    }
    guest.setAttribute("src", entry.url);
  }, [entry.url, key]);
  const retry = useCallback(() => {
    setViewError(null);
    attemptRef.current += 1;
    probeInFlightRef.current = null;
    const guest = guestRef.current;
    if (current?.partition && guest) {
      brokenGuests.delete(guest);
      crashedGuests.delete(guest);
      setReadyKey(null);
      setPaintedKey(null);
      paintedKeyRef.current = null;
      readyKeyRef.current = null;
      const failedUrl = (guest as HTMLElement & { getURL?: () => string }).getURL?.() ?? "";
      const target = retryTarget(failedUrl, retriedUrlRef.current, landingUrl(entry));
      retriedUrlRef.current = failedUrl;
      const loadURL = (guest as HTMLElement & { loadURL?: (url: string) => void }).loadURL;
      if (target === "landing" && typeof loadURL === "function") {
        try {
          loadURL.call(guest, landingUrl(entry));
          return;
        } catch {
          // Fall through to a plain reload.
        }
      }
      const reload = (guest as HTMLElement & { reload?: () => void }).reload;
      if (typeof reload !== "function") {
        // Without reload there is nothing to retry: surface an honest error
        // instead of a silent no-op that would leave the guest loading forever.
        setViewError({
          key,
          message: `Unable to reload ${entry.displayName}.`,
          canRetry: true,
        });
        return;
      }
      try {
        reload.call(guest);
      } catch {
        setViewError({
          key,
          message: `Unable to reload ${entry.displayName}.`,
          canRetry: true,
        });
      }
      return;
    }
    // Partition setup failed or never finished: rerun getConfig without touching
    // any keychain, session, or profile state.
    setResult(null);
    setReadyKey(null);
    setPaintedKey(null);
    paintedKeyRef.current = null;
    readyKeyRef.current = null;
    loadConfig();
  }, [current?.partition, entry, key, loadConfig]);
  useEffect(() => {
    const guest = guestRef.current;
    if (!guest) return;
    guestReloaders.set(guest, retry);
    return () => {
      guestReloaders.delete(guest);
    };
  }, [retry]);
  // A crashed pane that is showing has nothing else to use, so Retry takes the keyboard. A pane
  // behind another one waits until it is shown rather than taking focus from the active app.
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const focusRetry = viewError?.key === key && viewError.crashed === true && active && visible;
  useEffect(() => {
    // The composer, a text field and an open dialog or menu keep the keyboard, as they do for the app.
    if (focusRetry && appFocusBlock(document) === null) retryButtonRef.current?.focus();
  }, [focusRetry]);
  const errorMessage =
    viewError?.key === key ? viewError.message : current?.error ? current.error : null;
  // Dismissing New tab must not hand the keyboard to a guest covered by Retry.
  useWorkspaceAppKeyboardFocus(guestRef, current?.partition, active && visible && !errorMessage);
  const errorRetryable = viewError?.key === key ? viewError.canRetry !== false : true;
  const navigating = useWorkspaceAppNavigating(entry);
  const loading =
    environmentId !== null && (readyKey !== key || navigating) && errorMessage === null;
  const isPending = loading && paintedKey !== key;
  const isRefreshing = loading && paintedKey === key;
  const loadState: WorkspaceAppLoadState =
    errorMessage !== null ? "error" : paintedKey === key ? "painted" : "pending";
  useEffect(() => {
    onLoadStateChange?.(appKey, loadState);
  }, [onLoadStateChange, appKey, loadState]);
  const toggleSettings = () => {
    consumeWorkspaceAppSettingsRequest(settingsRequest?.token ?? -1);
    try {
      layoutStorage.setItem(
        `agent-native.app-settings:${shellAppKey(entry)}`,
        String(!settingsOpen),
      );
    } catch {
      // Settings remain usable when storage is unavailable.
    }
    setSettingsState({
      open: !settingsOpen,
      generation: null,
    });
  };
  const openThisAppChat = () => {
    if (mode === "fullPage") {
      openAppChatHandler?.(shellAppKey(entry));
      setWorkspaceAppMode("panel");
      return;
    }
    setWorkspaceAppMode("fullPage");
  };
  return (
    <div
      className="relative isolate flex h-full min-h-0 flex-col"
      inert={!active || !visible}
      aria-hidden={!active}
      data-workspace-app={shellAppKey(entry)}
      data-workspace-app-environment={environmentId ?? undefined}
      data-app-mode={mode}
    >
      {showHeader && (active || staged) ? (
        <header
          className="drag-region flex h-[var(--workspace-topbar-height)] min-w-0 shrink-0 select-none items-center gap-2.5 border-b border-hairline pr-2.5 pl-3.5 text-[13px] font-[550]"
          data-workspace-app-header
        >
          {mode === "fullPage" ? (
            <>
              {tooltip(
                "Open chat",
                <button
                  type="button"
                  aria-label="Open chat"
                  data-opens-chat=""
                  onClick={openThisAppChat}
                  className={paneButton}
                >
                  <ShellIcon icon={IconMessage} />
                </button>,
              )}
              <span aria-hidden="true" className="h-4 w-px shrink-0 bg-hairline" />
            </>
          ) : null}
          <span className="flex min-w-0 items-center gap-2.5">
            <AppMark entry={entry} size={22} />
            <span className="min-w-0 truncate">{entry.displayName}</span>
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
            {foreignSignInKey === key
              ? tooltip(
                  `Back to ${entry.displayName}`,
                  <button
                    type="button"
                    aria-label={`Back to ${entry.displayName}`}
                    onClick={backToApp}
                    className={paneButton}
                  >
                    <ShellIcon icon={IconArrowLeft} />
                  </button>,
                )
              : null}
            {appSettingsContent
              ? tooltip(
                  "App settings",
                  <button
                    type="button"
                    aria-label="App settings"
                    aria-pressed={settingsOpen}
                    onClick={toggleSettings}
                    className={`${paneButton}${settingsOpen ? " bg-hover text-foreground" : ""}`}
                  >
                    <ShellIcon icon={IconSettings} />
                  </button>,
                )
              : null}
            {appHeaderMenu?.(entry, { mode, className: paneButton })}
            {tooltip(
              `Close ${entry.displayName}`,
              <button
                type="button"
                aria-label={`Close ${entry.displayName}`}
                onClick={closeWorkspaceApp}
                className={paneButton}
              >
                <ShellIcon icon={IconX} />
              </button>,
            )}
          </div>
        </header>
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {!environmentId ? (
          <div className="p-4 text-sm text-muted-foreground">Desktop connection unavailable.</div>
        ) : current?.partition ? (
          <webview
            ref={guestRef}
            inert={!!errorMessage}
            {...({ allowpopups: "true" } as unknown as {
              readonly allowpopups?: boolean;
            })}
            key={key}
            partition={current.partition}
            webpreferences="sandbox=yes,contextIsolation=yes,nodeIntegration=no"
            className="min-h-0 w-full flex-1"
          />
        ) : null}
        {!showHeader && foreignSignInKey === key ? (
          <button
            type="button"
            className={`absolute top-2 left-2 z-20 bg-background ${paneButton}`}
            aria-label={`Back to ${entry.displayName}`}
            onClick={backToApp}
          >
            <ShellIcon icon={IconArrowLeft} />
          </button>
        ) : null}
        <div
          aria-live="polite"
          aria-atomic="true"
          className={
            connectingKey === key
              ? "pointer-events-none absolute inset-x-3 top-3 z-20 rounded-md border border-border bg-background p-3 text-sm shadow-sm"
              : "sr-only"
          }
        >
          {connectingKey === key ? "Connecting…" : ""}
        </div>
        {warning?.key === key && connectingKey !== key ? (
          <div
            role="alert"
            className="absolute inset-x-3 top-3 z-20 flex items-start justify-between gap-3 rounded-md border border-border bg-background p-3 text-sm shadow-sm"
          >
            <p>{warning.message}</p>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setWarning(null)}
              className={headerButton}
            >
              <IconX size={16} />
            </button>
          </div>
        ) : null}
        {settingsMounted ? (
          <section
            data-workspace-app-settings
            aria-label={`${entry.displayName} settings`}
            className="absolute inset-0 z-30 overflow-y-auto bg-background p-4"
          >
            {!showHeader ? (
              <button
                type="button"
                className={paneButton}
                aria-label={`Back to ${entry.displayName}`}
                onClick={toggleSettings}
              >
                <ShellIcon icon={IconArrowLeft} />
              </button>
            ) : null}
            {appSettingsContent}
          </section>
        ) : null}
        {errorMessage ? (
          <div
            role="alert"
            className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-background p-4 text-center text-sm"
          >
            <p>{errorMessage}</p>
            {errorRetryable ? (
              <button ref={retryButtonRef} type="button" onClick={retry} className={retryButton}>
                Retry
              </button>
            ) : null}
          </div>
        ) : isRefreshing ? (
          <div
            role="progressbar"
            aria-label={`Loading ${entry.displayName}`}
            className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 bg-primary/70"
          />
        ) : isPending && !staged ? (
          // Keep the native guest compositable while waiting for its first paint.
          <div
            role="status"
            className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-background text-sm text-muted-foreground"
          >
            <IconLoader2
              size={16}
              className="animate-spin motion-reduce:animate-none"
              aria-hidden
            />
            Loading {entry.displayName}
          </div>
        ) : null}
      </div>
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
  visible = true,
  appSettings,
  showHeader = true,
  appHeaderMenu,
  starterMods,
}: {
  environmentId: EnvironmentId | null;
  getConfig: (environmentId: EnvironmentId, profileId: string) => Promise<{ partition: string }>;
  mode?: WorkspaceAppMode;
  visible?: boolean;
  appSettings?: ((entry: ShellAppEntry) => ReactNode) | undefined;
  showHeader?: boolean;
  appHeaderMenu?: WorkspaceAppHeaderMenu | undefined;
  starterMods?: Readonly<Record<string, readonly string[]>> | undefined;
}) {
  const apps = useWorkspaceAppCache();
  const activeEntry = useWorkspaceApp();
  const error = useWorkspaceAppError();
  const activeKey = activeEntry ? shellAppKey(activeEntry) : null;
  // Switching keeps the painted app on screen while the next one loads behind it, then swaps it in
  // once it paints or fails. A first open, or a switch away from an app that never painted, shows
  // the next app's own loading state at once.
  const [loadStates, setLoadStates] = useState<ReadonlyMap<string, WorkspaceAppLoadState>>(
    () => new Map(),
  );
  const reportLoadState = useCallback((appKey: string, state: WorkspaceAppLoadState) => {
    setLoadStates((previous) =>
      previous.get(appKey) === state ? previous : new Map(previous).set(appKey, state),
    );
  }, []);
  const [shownKey, setShownKey] = useState<string | null>(activeKey);
  const keepPrevious =
    activeKey !== null &&
    shownKey !== null &&
    shownKey !== activeKey &&
    (loadStates.get(activeKey) ?? "pending") === "pending" &&
    loadStates.get(shownKey) === "painted" &&
    apps.some((app) => shellAppKey(app.entry) === shownKey) &&
    apps.some(
      (app) =>
        shellAppKey(app.entry) === activeKey &&
        (app.environmentId === undefined || app.environmentId === environmentId),
    );
  const displayedKey = keepPrevious ? shownKey : activeKey;
  if (displayedKey !== shownKey) setShownKey(displayedKey);
  // No app open means no app surface to adopt: the frame goes back to its own tokens.
  useEffect(() => {
    if (activeKey === null && typeof document !== "undefined")
      applyGuestSurface(null, document.documentElement);
  }, [activeKey]);
  // Keep existing guests in their assigned partitions until their close veto permits retirement.
  useEffect(() => {
    setWorkspaceAppEnvironment(environmentId);
  }, [environmentId]);
  useEffect(() => {
    if (!environmentId) return;
    return startWorkspaceAppPreload();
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
        visible={visible}
        appSettings={appSettings}
        showHeader={showHeader}
        appHeaderMenu={appHeaderMenu}
        starterMods={starterMods}
      />
    ) : null;
  if (!apps.length) return null;
  // Sort host wrappers by intrinsic key so React never moves an existing wrapper
  // when the least-recently-used cache order changes; a moved wrapper detaches
  // and recreates its Electron guest. The cache array itself stays
  // least-recently-used-first for eviction.
  const orderedApps = [...apps].sort((left, right) => {
    const leftKey = shellAppKey(left.entry);
    const rightKey = shellAppKey(right.entry);
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  return (
    // Keep errors, progress and settings below the sibling New tab picker.
    <div className="relative isolate h-full min-h-0 min-w-0" inert={!visible}>
      {error ? (
        <div
          role="alert"
          className="absolute inset-x-3 top-14 z-10 rounded-md border border-border bg-background p-3 text-sm shadow-sm"
        >
          {error}
          {retryPaneRead ? (
            <button
              type="button"
              className={retryButton}
              onClick={() => {
                void retryPaneRead?.();
              }}
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : null}
      {keepPrevious && activeEntry ? (
        <div
          role="progressbar"
          aria-label={`Loading ${activeEntry.displayName}`}
          className="pointer-events-none absolute inset-x-0 top-[var(--workspace-topbar-height)] z-20 h-0.5 animate-pulse bg-primary/70 motion-reduce:animate-none"
        />
      ) : null}
      {orderedApps.map((app) => {
        const key = shellAppKey(app.entry);
        const inEnvironment =
          app.environmentId === undefined || app.environmentId === environmentId;
        const isActive = key === displayedKey && inEnvironment;
        // Staged sits under the shown app (not visibility-hidden) so the guest can paint.
        const isStaged = keepPrevious && key === activeKey && inEnvironment;
        return (
          <div
            key={key}
            className={
              isActive
                ? keepPrevious
                  ? "absolute inset-0 z-10 bg-background"
                  : "absolute inset-0"
                : isStaged
                  ? "absolute inset-0 z-0"
                  : app.prewarmed
                    ? "pointer-events-none absolute inset-0 opacity-0"
                    : "invisible absolute inset-0"
            }
            inert={!isActive}
            aria-hidden={!isActive}
          >
            <WorkspaceAppSurface
              entry={app.entry}
              environmentId={app.environmentId === undefined ? environmentId : app.environmentId}
              getConfig={getConfig}
              mode={mode}
              active={isActive}
              staged={isStaged}
              prewarmed={app.prewarmed === true && inEnvironment}
              visible={visible}
              appSettings={appSettings}
              showHeader={showHeader}
              appHeaderMenu={appHeaderMenu}
              starterMods={inEnvironment ? starterMods : undefined}
              onLoadStateChange={reportLoadState}
            />
          </div>
        );
      })}
    </div>
  );
}

export function WorkspaceAppLayout({
  children,
  compactChat = false,
}: {
  children: ReactNode;
  compactChat?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const storageKey = chatPaneWidthKey(typeof window === "undefined" ? "" : window.name);
  const [preferredWidth, setPreferredWidth] = useState<number | null>(() => {
    try {
      const saved = layoutStorage.getItem(storageKey);
      return saved === null ? null : Number(saved);
    } catch {
      return null;
    }
  });
  const [available, setAvailable] = useState(0);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);
  useLayoutEffect(() => {
    const node = container.current;
    if (!node) return;
    const update = () => setAvailable(node.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const defaultWidth = compactChat ? CHAT_PANE_MIN_WIDTH : CHAT_PANE_DEFAULT_WIDTH;
  const width = chatPaneWidth(preferredWidth ?? defaultWidth, available);
  const save = (next: number | null) => {
    setPreferredWidth(next);
    try {
      if (next === null) layoutStorage.removeItem(storageKey);
      else layoutStorage.setItem(storageKey, String(next));
    } catch {
      // Resizing remains available when local persistence is unavailable.
    }
  };
  const parts = Children.toArray(children);
  return (
    <div
      ref={container}
      className="workspace-app-layout relative flex h-dvh min-h-0 min-w-0 flex-1"
      style={{ "--workspace-chat-width": `${width}px` } as CSSProperties}
      data-chat-resizing={dragging || undefined}
    >
      {parts[0]}
      <div
        role="separator"
        aria-label="Chat width"
        aria-orientation="vertical"
        aria-valuemin={chatPaneWidth(0, available)}
        aria-valuemax={chatPaneWidth(Number.MAX_SAFE_INTEGER, available)}
        aria-valuenow={width}
        aria-valuetext={`${Math.round(width)} pixels`}
        tabIndex={0}
        className="workspace-chat-resizer"
        aria-description="Drag or use arrow keys to resize chat. Double-click or press Enter to reset."
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { startX: event.clientX, startWidth: width };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          save(
            chatPaneWidth(drag.current.startWidth + event.clientX - drag.current.startX, available),
          );
        }}
        onPointerUp={(event) => {
          drag.current = null;
          setDragging(false);
          event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
          setDragging(false);
        }}
        onDoubleClick={() => save(null)}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 40 : 10;
          const next =
            event.key === "ArrowLeft"
              ? width - step
              : event.key === "ArrowRight"
                ? width + step
                : event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? Number.MAX_SAFE_INTEGER
                    : event.key === "Enter"
                      ? defaultWidth
                      : null;
          if (next === null) return;
          event.preventDefault();
          save(chatPaneWidth(next, available));
        }}
      />
      {parts.slice(1)}
    </div>
  );
}
