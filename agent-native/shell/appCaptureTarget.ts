export type AppCaptureSurfaceKind =
  | "editor-frame"
  | "app-tab"
  | "t3-view"
  | "workspace-webview"
  | "unsupported";

export type AppCaptureRouteKind = "local" | "hosted";

export interface AppCaptureTarget {
  readonly key: string;
  readonly appId: string;
  readonly appName: string;
  readonly kind: AppCaptureSurfaceKind;
  readonly token: string;
  readonly routeKind?: AppCaptureRouteKind | undefined;
  readonly url?: string | undefined;
  readonly autoFallback?: boolean | undefined;
  readonly unsupportedReason?: string | undefined;
  readonly getElement?: (() => HTMLElement | null) | undefined;
  readonly getGuestWebContentsId?: (() => number | null) | undefined;
  readonly getUrl?: (() => string) | undefined;
}

const targets = new Map<string, AppCaptureTarget>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function registerAppCaptureTarget(target: AppCaptureTarget): () => void {
  targets.set(target.key, target);
  notify();
  return () => {
    if (targets.get(target.key) === target) {
      targets.delete(target.key);
      notify();
    }
  };
}

export function currentAppCaptureTarget(key: string): AppCaptureTarget | null {
  return targets.get(key) ?? null;
}

export function subscribeAppCaptureTarget(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetAppCaptureTargets(): void {
  if (targets.size === 0) return;
  targets.clear();
  notify();
}
