// @effect-diagnostics globalFetch:off - Serialized guest code uses the signed-in browser session.
// @effect-diagnostics globalTimers:off globalDate:off - The refresh timer drives a guest webview call, not an Effect program.
import { useLayoutEffect, useRef, type RefObject } from "react";

// Hosted foreground-only Calendar admits a page read only with the app's short-lived UI capability
// cookie, which a fresh page load lacks. The pane mints it on load. Mail waits on its own fix.
const FOREGROUND_CAPABILITY_PATHS = ["/calendar-2"];
const CAPABILITY_PATH = "_agent-native/ui-capability";
const REFRESH_MS = 8 * 60 * 1000;
const CHECK_MS = 30 * 1000;

export function needsForegroundUiCapability(baseUrl: string): boolean {
  if (!URL.canParse(baseUrl)) return false;
  const path = new URL(baseUrl).pathname.replace(/\/+$/, "");
  return FOREGROUND_CAPABILITY_PATHS.some((suffix) => path.endsWith(suffix));
}

// Serialized into the guest; it must use only its arguments and browser globals.
export async function mintWorkspaceAppUiCapability(
  baseUrl: string,
  capabilityPath: string,
): Promise<boolean> {
  try {
    // A pane the person cannot see must not keep its background reads admitted as foreground.
    if (document.visibilityState !== "visible") return false;
    const base = new URL(baseUrl);
    const page = new URL(location.href);
    const basePath = base.pathname.replace(/\/+$/, "");
    if (
      page.origin !== base.origin ||
      !(page.pathname === basePath || page.pathname.startsWith(`${basePath}/`))
    )
      return false;
    base.pathname = `${basePath}/`;
    base.search = "";
    base.hash = "";
    const target = new URL(capabilityPath, base);
    if (target.origin !== page.origin) return false;
    const response = await fetch(target.href, {
      credentials: "include",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    void response.arrayBuffer().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
}

type CapabilityGuest = HTMLElement & {
  executeJavaScript?: (code: string) => Promise<unknown>;
  reload?: () => void;
};

const capabilitySettling = new WeakMap<HTMLElement, Promise<void>>();

export async function workspaceAppCapabilitySettled(
  guest: HTMLElement,
  timeoutMs = 10_000,
): Promise<void> {
  const pending = capabilitySettling.get(guest);
  if (!pending) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      pending,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, timeoutMs));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mints on each load while the pane is visible, reloads once after the first mint so the page's
 * first reads carry it, and re-mints shortly before the 10-minute capability lapses. A hidden pane
 * never mints, so its capability lapses as it would in a background browser tab.
 */
export function useWorkspaceAppUiCapability(
  baseUrl: string,
  guestRef: RefObject<HTMLElement | null>,
  partition: string | undefined,
  shown: boolean,
) {
  // The guest reports "visible" even behind another selected app, so the host's own view decides.
  const shownRef = useRef(shown);
  const settlingRef = useRef<(() => void) | undefined>(undefined);
  const refreshRef = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    shownRef.current = shown;
    if (shown) refreshRef.current?.();
    else settlingRef.current?.();
  }, [shown]);
  useLayoutEffect(() => {
    const guest = guestRef.current as CapabilityGuest | null;
    if (!guest || !partition || !needsForegroundUiCapability(baseUrl)) return;
    const code = `(${mintWorkspaceAppUiCapability.toString()})(${JSON.stringify(baseUrl)}, ${JSON.stringify(CAPABILITY_PATH)})`;
    let reloaded = false;
    let mintedAt: number | null = null;
    let minting = false;
    let active = true;
    let finishSettling: (() => void) | undefined;
    const reloadReady = () => {
      if (finishSettling) guest.addEventListener("did-finish-load", finishSettling, { once: true });
    };
    const beginSettling = () => {
      if (finishSettling) return finishSettling;
      let resolve!: () => void;
      const pending = new Promise<void>((done) => {
        resolve = done;
      });
      const finish = () => {
        clearTimeout(timer);
        guest.removeEventListener("dom-ready", reloadReady);
        guest.removeEventListener("did-finish-load", finish);
        if (finishSettling === finish) {
          finishSettling = undefined;
          settlingRef.current = undefined;
        }
        if (capabilitySettling.get(guest) === pending) capabilitySettling.delete(guest);
        resolve();
      };
      const timer = setTimeout(finish, 10_000);
      capabilitySettling.set(guest, pending);
      finishSettling = finish;
      settlingRef.current = finish;
      return finish;
    };
    const mint = async () => {
      if (!shownRef.current || minting) return;
      minting = true;
      const finish = reloaded ? undefined : beginSettling();
      try {
        const minted = await guest.executeJavaScript?.(code);
        if (!active || !shownRef.current || minted !== true) {
          finish?.();
          return;
        }
        mintedAt = Date.now();
        if (!reloaded) {
          reloaded = true;
          // The original document can still finish loading while the mint is in flight.
          // Only a load after the next dom-ready belongs to the reload.
          if (finish && guest.reload)
            guest.addEventListener("dom-ready", reloadReady, { once: true });
          else finish?.();
          guest.reload?.();
        }
      } catch {
        finish?.();
        // The guest is not attached yet; the next dom-ready or tick mints again.
      } finally {
        minting = false;
      }
    };
    const tick = () => {
      if (mintedAt === null || Date.now() - mintedAt >= REFRESH_MS) void mint();
    };
    refreshRef.current = tick;
    if (shownRef.current) beginSettling();
    guest.addEventListener("dom-ready", mint);
    const timer = setInterval(tick, CHECK_MS);
    return () => {
      refreshRef.current = undefined;
      active = false;
      guest.removeEventListener("dom-ready", mint);
      clearInterval(timer);
      finishSettling?.();
    };
  }, [baseUrl, guestRef, partition]);
}
