const probes = new Set<() => boolean>();
const recordingProbes = new Set<() => boolean>();

/** Registers in-flight local mod work, such as a build, that an automatic update must not cut off. */
export function trackLocalModWork(busy: () => boolean): () => void {
  probes.add(busy);
  return () => {
    probes.delete(busy);
  };
}

/** Registers an active meeting or screen recording that automatic updates must defer and manual restarts warn about. */
export function trackRecordingWork(busy: () => boolean): () => void {
  recordingProbes.add(busy);
  return () => {
    recordingProbes.delete(busy);
  };
}

export function recordingWorkActive(): boolean {
  for (const busy of recordingProbes) if (busy()) return true;
  return false;
}

export function localModWorkActive(): boolean {
  for (const busy of probes) if (busy()) return true;
  return recordingWorkActive();
}

// Register before scheduling work, including time spent waiting for a previous operation.
export async function withLocalModWork<T>(work: () => Promise<T>): Promise<T> {
  const release = trackLocalModWork(() => true);
  try {
    return await work();
  } finally {
    release();
  }
}
