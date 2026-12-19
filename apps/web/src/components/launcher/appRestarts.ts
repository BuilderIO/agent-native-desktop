// While a local app restarts, the host answers shell requests for it with "App is closed."
// That is not a stop. The shell must not close the tab over it.
const active = new Map<string, { count: number; startedAt: number }>();
const listeners = new Set<(id: string) => void>();

export function isAppRestarting(id: string) {
  return active.has(id);
}

/** When the oldest restart still running for `id` began. */
export function appRestartStartedAt(id: string) {
  return active.get(id)?.startedAt;
}

export function onAppRestarted(listener: (id: string) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function trackAppRestart<T>(id: string, run: () => Promise<T>): Promise<T> {
  const entry = active.get(id);
  active.set(id, { count: (entry?.count ?? 0) + 1, startedAt: entry?.startedAt ?? Date.now() });
  try {
    return await run();
  } finally {
    const left = active.get(id);
    if (left && left.count > 1) active.set(id, { ...left, count: left.count - 1 });
    else {
      active.delete(id);
      for (const listener of listeners) listener(id);
    }
  }
}

// The mounted launcher owns each open app's reload (edition, tab and frames); agent tools reach it here.
export type ReloadOutcome = "reopened" | "declined" | "blocked" | "failed" | "unverified";
type AppReloader = (id: string, current: () => boolean) => Promise<ReloadOutcome>;
let reloader: AppReloader | null = null;

export function handleAppReloads(run: AppReloader) {
  reloader = run;
  return () => {
    if (reloader === run) reloader = null;
  };
}

export async function reloadApp(id: string, current: () => boolean): Promise<ReloadOutcome> {
  if (!reloader || !current() || isAppRestarting(id)) return "blocked";
  return reloader(id, current).catch(() => "failed" as const);
}

// A remount request is not evidence of a successful reopen. Only the mounted
// guest's paint (or a placed native child view) can acknowledge it.
const painted = new Map<string, (frame?: HTMLIFrameElement) => void>();

export function reportReloadPaint(id: string, frame?: HTMLIFrameElement) {
  painted.get(id)?.(frame);
}

export function waitForReloadPaint(id: string, matches: (frame?: HTMLIFrameElement) => boolean) {
  return new Promise<ReloadOutcome>((resolve) => {
    function finish(outcome: ReloadOutcome) {
      clearTimeout(timer);
      painted.delete(id);
      resolve(outcome);
    }
    const timer = setTimeout(() => finish("unverified"), 15_000);
    painted.set(id, (frame) => {
      if (matches(frame)) finish("reopened");
    });
  });
}
