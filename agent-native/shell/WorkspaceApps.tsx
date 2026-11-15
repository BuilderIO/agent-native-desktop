import { IconArrowsMaximize, IconMessageCircle, IconX } from "@tabler/icons-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { EnvironmentId } from "@t3tools/contracts";
import { shellAppKey, type ShellAppEntry } from "./appProfile";

import { workspaceAppEntries, subscribeWorkspaceApps } from "./useWorkspaceAppEntries";
const storageKey = "agent-native.workspace-app";
const headerButton =
  "flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const listeners = new Set<() => void>();
function lookup(key: string | null) {
  return workspaceAppEntries().find((entry) => shellAppKey(entry) === key) ?? null;
}
let selected = (() => {
  try {
    return typeof window === "undefined" ? null : lookup(window.localStorage.getItem(storageKey));
  } catch (cause) {
    throw new Error("Unable to read saved workspace app selection", { cause });
  }
})();
export type WorkspaceAppMode = "fullPage" | "panel";
let appMode: WorkspaceAppMode = "fullPage";
export function setWorkspaceAppMode(mode: WorkspaceAppMode) {
  if (appMode === mode) return;
  appMode = mode;
  listeners.forEach((listener) => listener());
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
function setSelected(entry: ShellAppEntry | null) {
  if (selected === entry) return;
  try {
    if (entry) window.localStorage.setItem(storageKey, shellAppKey(entry));
    else window.localStorage.removeItem(storageKey);
  } catch (cause) {
    throw new Error("Unable to save workspace app selection", { cause });
  }
  selected = entry;
  listeners.forEach((listener) => listener());
}
let selectionRequest = 0;
async function allowAppClose(): Promise<boolean> {
  if (!(globalThis as typeof globalThis & { desktopBridge?: unknown }).desktopBridge) return true;
  const native = (
    globalThis as typeof globalThis & {
      desktopBridge?: { native?: { closeWorkspaceApps?: () => Promise<boolean> } };
    }
  ).desktopBridge?.native;
  try {
    return (await native?.closeWorkspaceApps?.()) === true;
  } catch {
    return false;
  }
}
export async function openWorkspaceApp(entry: ShellAppEntry, mode: WorkspaceAppMode = "fullPage") {
  const validated = lookup(shellAppKey(entry));
  if (!validated) throw new Error("Workspace app is not in the allowed catalog");
  const request = ++selectionRequest;
  if (selected && shellAppKey(selected) !== shellAppKey(validated)) {
    if (!(await allowAppClose()) || request !== selectionRequest) return;
  }
  setWorkspaceAppMode(mode);
  setSelected(validated);
}
export async function closeWorkspaceApp() {
  const request = ++selectionRequest;
  if (selected && (!(await allowAppClose()) || request !== selectionRequest)) return;
  setSelected(null);
}
subscribeWorkspaceApps(() => {
  if (selected && !lookup(shellAppKey(selected))) setSelected(null);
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

export function selectedWorkspaceAppKey(): string | null {
  return selected ? shellAppKey(selected) : null;
}

export function WorkspaceAppSurface({
  entry,
  environmentId,
  getConfig,
  mode = "fullPage",
}: {
  entry: ShellAppEntry;
  mode?: WorkspaceAppMode;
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
    <div className="flex h-full min-h-0 flex-col">
      <header className="drag-region flex h-12 shrink-0 select-none items-center justify-between border-b border-border px-4">
        <span className="font-medium">{entry.displayName}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label={modeLabel}
            // oxlint-disable-next-line t3code/no-native-title-tooltip -- The shell package cannot import the web app's Tooltip; this icon button keeps its aria-label and a native hint.
            title={modeLabel}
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
            // oxlint-disable-next-line t3code/no-native-title-tooltip -- The shell package cannot import the web app's Tooltip; this icon button keeps its aria-label and a native hint.
            title="Close app"
            onClick={closeWorkspaceApp}
            className={headerButton}
          >
            <IconX size={16} />
          </button>
        </div>
      </header>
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
