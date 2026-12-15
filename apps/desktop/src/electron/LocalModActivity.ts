const probes = new Set<() => boolean>();

/** Registers in-flight local mod work, such as a build, that an automatic update must not cut off. */
export function trackLocalModWork(busy: () => boolean): () => void {
  probes.add(busy);
  return () => {
    probes.delete(busy);
  };
}

export function localModWorkActive(): boolean {
  for (const busy of probes) if (busy()) return true;
  return false;
}
