import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { source } from "./sourceClient";

export interface NativeReloadStatus {
  readonly running: boolean;
  readonly changesPending: boolean;
  readonly autoReload: boolean;
  /** Names the pending change, so a reload the user declined is not retried for the same change. */
  readonly changeToken: string | null;
  /** Whether a change restarts the app, applies inside it, or waits for the user in its window. */
  readonly applyMode?: "restart" | "in-place" | "manual";
}

export type NativeReloadOutcome = "reloaded" | "opened" | "applied" | "pending" | "blocked";

async function request(
  action: "nativeReloadStatus" | "nativeReload" | "nativeReloadAuto",
  id: string,
  enabled?: boolean,
  background?: boolean,
) {
  const reply = await source({
    action,
    id,
    ...(enabled === undefined ? {} : { enabled }),
    ...(background ? { background } : {}),
  });
  if (!reply.nativeReload) throw new Error(`Missing reload status for ${id}.`);
  return reply.nativeReload as NativeReloadStatus & { readonly reload?: NativeReloadOutcome };
}

export function nativeReloadStatus(appId: string) {
  return request("nativeReloadStatus", appId);
}

export function managedNativeApp(
  state:
    | {
        readonly installed: boolean;
        readonly verified: boolean;
        readonly source: string | null;
      }
    | null
    | undefined,
) {
  return state?.installed === true && state.verified === true && state.source === "managed";
}

export function manualNativeReload(appId: string, status: NativeReloadStatus | null) {
  return appId === "ghostty" || status?.applyMode === "manual";
}

export const reloadNativeApp = (appId: string, background = false) =>
  request("nativeReload", appId, undefined, background);

const POLL_MS = 3000;

/**
 * A separate-window app reads its settings and mods once, at start. This follows whether the
 * running copy is behind, reloads it on request, and reloads it by itself when the user has asked
 * for that. A reload the app refused (an unsaved document) is not retried for the same change.
 */
export function useNativeReload(
  appId: string,
  enabled = true,
  mode: "preference" | "manual" = "preference",
) {
  const [status, setStatus] = useState<NativeReloadStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const declined = useRef<string | null>(null);
  const working = useRef(false);

  const reload = useStableCallback(async (background: boolean = false) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    const result = await reloadNativeApp(appId, background).catch(() => null);
    if (result) {
      setStatus(result);
      const left = result.reload === "blocked" || result.reload === "pending";
      setBlocked(left);
      declined.current = left ? result.changeToken : null;
    } else {
      setBlocked(true);
    }
    working.current = false;
    setBusy(false);
  });

  const setAutoReload = useStableCallback(async (enabled: boolean) => {
    setStatus((current) => (current ? { ...current, autoReload: enabled } : current));
    try {
      setStatus(await request("nativeReloadAuto", appId, enabled));
    } catch {
      setStatus(await nativeReloadStatus(appId).catch(() => null));
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the host, which owns whether the running app is behind, and starts the reload the user opted into.
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    async function poll() {
      const next = await nativeReloadStatus(appId).catch(() => null);
      if (!live) return;
      setStatus(next);
      if (!next?.running) setBlocked(false);
      if (
        next?.running &&
        mode === "preference" &&
        !manualNativeReload(appId, next) &&
        next.autoReload &&
        next.changesPending &&
        next.changeToken !== declined.current
      )
        await reload(true);
    }
    void poll();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [appId, enabled, mode, reload]);

  return { status, busy, blocked, reload, setAutoReload };
}
