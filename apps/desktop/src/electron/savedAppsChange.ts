const listeners = new Set<() => void>();

/** The apps a paired phone can list changed on this Mac. */
export function savedAppsChanged(): void {
  for (const listener of listeners) listener();
}

export function onSavedAppsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
