export const MAX_CONCURRENT_INLINE_PREVIEW_LOADS = 3;

interface Waiter {
  readonly grant: () => void;
  cancelled: boolean;
}

let activeLoads = 0;
const waitQueue: Waiter[] = [];

function drainQueue(): void {
  while (activeLoads < MAX_CONCURRENT_INLINE_PREVIEW_LOADS) {
    const next = waitQueue.shift();
    if (!next) return;
    if (next.cancelled) continue;
    activeLoads += 1;
    next.grant();
  }
}

/**
 * Limits how many inline app previews boot concurrently so a burst of buffered cards does not
 * saturate renderer and network work while scrolling. Returns an idempotent release function.
 */
export function acquireInlinePreviewLoadSlot(onGrant: () => void): () => void {
  let released = false;
  let granted = false;

  if (activeLoads < MAX_CONCURRENT_INLINE_PREVIEW_LOADS) {
    activeLoads += 1;
    granted = true;
    onGrant();
    return () => {
      if (released) return;
      released = true;
      activeLoads = Math.max(0, activeLoads - 1);
      drainQueue();
    };
  }

  const waiter: Waiter = {
    cancelled: false,
    grant: () => {
      if (released) {
        activeLoads = Math.max(0, activeLoads - 1);
        drainQueue();
        return;
      }
      granted = true;
      onGrant();
    },
  };
  waitQueue.push(waiter);

  return () => {
    if (released) return;
    released = true;
    if (!granted) {
      waiter.cancelled = true;
      const index = waitQueue.indexOf(waiter);
      if (index !== -1) waitQueue.splice(index, 1);
      return;
    }
    activeLoads = Math.max(0, activeLoads - 1);
    drainQueue();
  };
}
