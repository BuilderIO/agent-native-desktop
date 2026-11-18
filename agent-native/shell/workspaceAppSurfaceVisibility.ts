import { useEffect, useRef, type RefObject } from "react";

// Agent-native apps treat a page as foreground only while its host has not flagged it hidden
// (core shared/surface-visibility.ts). A guest webview reports "visible" behind another selected
// app, so the pane sets the same window flag and event the core host script does.
const SURFACE_HIDDEN_FLAG = "__agentNativeSurfaceHidden";
const SURFACE_VISIBILITY_EVENT = "agentnative:surfacevisibilitychange";

export function surfaceVisibilityScript(hidden: boolean): string {
  return `(() => {
  const next = ${hidden ? "true" : "false"};
  if (window[${JSON.stringify(SURFACE_HIDDEN_FLAG)}] === next) return next;
  window[${JSON.stringify(SURFACE_HIDDEN_FLAG)}] = next;
  window.dispatchEvent(new Event(${JSON.stringify(SURFACE_VISIBILITY_EVENT)}));
  return next;
})();`;
}

type VisibilityGuest = HTMLElement & { executeJavaScript?: (code: string) => Promise<unknown> };

function applyHidden(guest: VisibilityGuest | null, hidden: boolean) {
  try {
    void guest?.executeJavaScript?.(surfaceVisibilityScript(hidden)).catch(() => {});
  } catch {
    // Not attached yet (Electron throws before dom-ready); dom-ready applies the current value.
  }
}

/** Keeps the guest's hidden flag equal to whether its pane is on screen, across page loads. */
export function useWorkspaceAppSurfaceVisibility(
  guestRef: RefObject<HTMLElement | null>,
  partition: string | undefined,
  shown: boolean,
) {
  const shownRef = useRef(shown);
  useEffect(() => {
    shownRef.current = shown;
    const guest = guestRef.current as VisibilityGuest | null;
    if (!partition) return;
    applyHidden(guest, !shown);
  }, [guestRef, partition, shown]);
  useEffect(() => {
    const guest = guestRef.current as VisibilityGuest | null;
    if (!guest || !partition) return;
    const apply = () => applyHidden(guest, !shownRef.current);
    guest.addEventListener("dom-ready", apply);
    return () => guest.removeEventListener("dom-ready", apply);
  }, [guestRef, partition]);
}
