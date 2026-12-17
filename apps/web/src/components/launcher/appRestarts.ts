// While a local app restarts, the host answers shell requests for it with "App is closed."
// That is not a stop. The shell must not close the tab over it.
const active = new Map<string, number>();
const listeners = new Set<(id: string) => void>();

export function isAppRestarting(id: string) {
  return (active.get(id) ?? 0) > 0;
}

export function onAppRestarted(listener: (id: string) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function trackAppRestart<T>(id: string, run: () => Promise<T>): Promise<T> {
  active.set(id, (active.get(id) ?? 0) + 1);
  try {
    return await run();
  } finally {
    const left = (active.get(id) ?? 1) - 1;
    if (left > 0) active.set(id, left);
    else {
      active.delete(id);
      for (const listener of listeners) listener(id);
    }
  }
}
