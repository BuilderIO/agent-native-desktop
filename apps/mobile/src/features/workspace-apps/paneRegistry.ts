import {
  closeCompanion,
  getCompanion,
  setCompanionMode,
  showCompanion,
  type Companion,
} from "./companionStore";
import type { PaneGuest, PaneHost } from "./paneRequest";

interface MountedGuest {
  readonly guest: PaneGuest;
  loadedId: number;
}

const guests = new Map<string, MountedGuest>();
const loadWaiters = new Map<string, Set<() => void>>();

/** The WebView of a thread's companion registers itself while it is mounted. */
export function registerGuest(key: string, guest: PaneGuest): () => void {
  const entry: MountedGuest = { guest, loadedId: 0 };
  guests.set(key, entry);
  return () => {
    if (guests.get(key) === entry) guests.delete(key);
  };
}

/** Called by the WebView when the page for `loadId` finished loading. */
export function reportLoaded(key: string, loadId: number) {
  const entry = guests.get(key);
  if (!entry) return;
  entry.loadedId = Math.max(entry.loadedId, loadId);
  for (const wake of loadWaiters.get(key) ?? []) wake();
}

const waitForLoad = (key: string, loadId: number, timeoutMs: number) =>
  new Promise<PaneGuest | null>((resolve) => {
    const finish = (value: PaneGuest | null) => {
      clearTimeout(timer);
      loadWaiters.get(key)?.delete(check);
      resolve(value);
    };
    const check = () => {
      const entry = guests.get(key);
      if (entry && entry.loadedId >= loadId) finish(entry.guest);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    let set = loadWaiters.get(key);
    if (!set) loadWaiters.set(key, (set = new Set()));
    set.add(check);
    check();
  });

const sameLocation = (companion: Companion, href: string, wanted: string, wholeApp: boolean) => {
  try {
    const current = new URL(href);
    const target = new URL(wanted);
    const mount = new URL(companion.baseUrl).pathname.replace(/\/$/, "");
    if (current.origin !== target.origin) return false;
    if (wholeApp) return current.pathname === mount || current.pathname.startsWith(`${mount}/`);
    return (
      current.pathname.replace(/\/$/, "") === target.pathname.replace(/\/$/, "") &&
      [...target.searchParams].every(([name, value]) => current.searchParams.get(name) === value)
    );
  } catch {
    return false;
  }
};

/** A thread's pane host: what the host connection drives when the agent asks to show or read the app. */
export function createThreadPaneHost(
  key: string,
  // The server gives a pane request 6s. A cold load that outlasts it would be answered too late, so
  // reply "still loading" first; the agent's retry finds the loaded page and is quick.
  loadTimeoutMs = 4_000,
): PaneHost & { readonly key: string } {
  return {
    key,
    mounted: (baseUrl) => {
      const companion = getCompanion(key);
      const entry = guests.get(key);
      return companion?.baseUrl === baseUrl && entry && entry.loadedId >= companion.loadId
        ? entry.guest
        : null;
    },
    show: async ({ app, name, baseUrl, url, wholeApp }) => {
      const current = getCompanion(key);
      const entry = guests.get(key);
      if (current?.baseUrl === baseUrl && entry && entry.loadedId >= current.loadId) {
        const href = String(await entry.guest.evaluate("location.href"));
        if (!sameLocation(current, href, url, wholeApp)) {
          await entry.guest.evaluate(
            `(async () => { var target = ${JSON.stringify(url)}; if (new URL(target).pathname.endsWith("/_agent-native/open")) target = (await fetch(target)).url; history.pushState(null, "", target); window.dispatchEvent(new PopStateEvent("popstate")); })()`,
          );
        }
        setCompanionMode(key, "app");
        return entry.guest;
      }
      const next = showCompanion(key, { app, name, baseUrl, url });
      return waitForLoad(key, next.loadId, loadTimeoutMs);
    },
  };
}

export { closeCompanion };
