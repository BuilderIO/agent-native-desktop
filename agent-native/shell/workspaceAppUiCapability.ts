// @effect-diagnostics globalFetch:off - Serialized guest code uses the signed-in browser session.
// @effect-diagnostics globalTimers:off globalDate:off - The refresh timer drives a guest webview call, not an Effect program.
import { useEffect, useRef, type RefObject } from "react";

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
  useEffect(() => {
    shownRef.current = shown;
  }, [shown]);
  useEffect(() => {
    const guest = guestRef.current as CapabilityGuest | null;
    if (!guest || !partition || !needsForegroundUiCapability(baseUrl)) return;
    const code = `(${mintWorkspaceAppUiCapability.toString()})(${JSON.stringify(baseUrl)}, ${JSON.stringify(CAPABILITY_PATH)})`;
    let reloaded = false;
    let mintedAt: number | null = null;
    const mint = async () => {
      if (!shownRef.current) return;
      try {
        if ((await guest.executeJavaScript?.(code)) !== true) return;
        mintedAt = Date.now();
        if (!reloaded) {
          reloaded = true;
          guest.reload?.();
        }
      } catch {
        // The guest is not attached yet; the next dom-ready or tick mints again.
      }
    };
    const tick = () => {
      if (mintedAt === null || Date.now() - mintedAt >= REFRESH_MS) void mint();
    };
    guest.addEventListener("dom-ready", mint);
    const timer = setInterval(tick, CHECK_MS);
    return () => {
      guest.removeEventListener("dom-ready", mint);
      clearInterval(timer);
    };
  }, [baseUrl, guestRef, partition]);
}
