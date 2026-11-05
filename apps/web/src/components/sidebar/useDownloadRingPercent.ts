import { useEffect, useRef, useState } from "react";

import { resolveDownloadRingPercent } from "./desktopUpdateRing";

/** How often the ring is redrawn while a download runs. */
export const DOWNLOAD_RING_TICK_MS = 120;

/**
 * The percentage the ring is drawing. The clock starts when the download becomes active, not when
 * the component mounts, so the ring and the button's tooltip can read the same number instead of
 * one of them quoting the stale 0% the bridge reports before any download event arrives.
 */
export function useDownloadRingPercent({
  active,
  realPercent,
}: {
  readonly active: boolean;
  readonly realPercent: number | null;
}): number {
  const startedAt = useRef<number | null>(null);
  const [shown, setShown] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the ring in step with a 120ms timer while a download runs: the download percent comes from outside React (the updater's progress events) and nothing re-renders this component between them, so the click has to be acknowledged on a timer
  useEffect(() => {
    if (!active) {
      startedAt.current = null;
      return;
    }
    if (startedAt.current === null) startedAt.current = Date.now();
    const tick = () =>
      setShown((previous) =>
        resolveDownloadRingPercent({
          elapsedMs: Date.now() - (startedAt.current ?? Date.now()),
          realPercent,
          previous,
        }),
      );
    tick();
    const timer = window.setInterval(tick, DOWNLOAD_RING_TICK_MS);
    return () => window.clearInterval(timer);
  }, [active, realPercent]);
  return active ? shown : 0;
}
