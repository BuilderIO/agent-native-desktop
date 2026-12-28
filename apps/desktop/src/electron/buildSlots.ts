export function createBuildSlots(limit: number) {
  let active = 0;
  const waiting = new Set<() => void>();
  function release() {
    const next = waiting.values().next().value;
    if (next) {
      waiting.delete(next);
      next();
    } else active--;
  }
  /** Resolves in request order, with the function that gives the slot back. */
  async function acquire(signal?: AbortSignal, onWait?: () => void) {
    signal?.throwIfAborted();
    if (active < limit) {
      active++;
      return release;
    }
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const cancel = () => {
      if (waiting.delete(resolve)) reject(signal!.reason);
    };
    waiting.add(resolve);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      onWait?.();
      await promise;
    } finally {
      waiting.delete(resolve);
      signal?.removeEventListener("abort", cancel);
    }
    return release;
  }
  return {
    acquire,
    /** Never nest: a build that waits for its own slot would never finish. */
    async run<T>(work: () => Promise<T>, signal?: AbortSignal, onWait?: () => void): Promise<T> {
      const done = await acquire(signal, onWait);
      try {
        signal?.throwIfAborted();
        return await work();
      } finally {
        done();
      }
    },
  };
}

/**
 * One at a time, whatever the Mac. Three cold editor installs on 18 cores took as long side by side
 * as in turn, but the first took twice as long and the CPU load was twice as high.
 */
export const buildSlots = createBuildSlots(1);
