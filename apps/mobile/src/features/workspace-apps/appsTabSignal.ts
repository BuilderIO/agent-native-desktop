import { useSyncExternalStore } from "react";

let taps = 0;
const listeners = new Set<() => void>();

/** The Apps tab was tapped while already showing; the tab goes back to its list. */
export function signalAppsTabTapped() {
  taps += 1;
  for (const listener of listeners) listener();
}

export function useAppsTabTaps(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => taps,
  );
}
