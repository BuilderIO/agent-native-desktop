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
type AppReloader = (id: string) => Promise<boolean | void>;
let reloader: AppReloader | null = null;

export function handleAppReloads(run: AppReloader) {
  reloader = run;
  return () => {
    if (reloader === run) reloader = null;
  };
}

/** False when no launcher is mounted or an editor refused to reload. */
export async function reloadApp(id: string) {
  if (!reloader) return false;
  return (await reloader(id)) !== false;
}
