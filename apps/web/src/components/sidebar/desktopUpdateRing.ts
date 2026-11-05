/** The click must visibly do something at once: Steve, 11/4, "nothing seemed to happen at first". */
export const RING_ACK_RAMP_MS = 400;
/** How far the ring travels before any real download event (aim ~15-20%, we use 18). */
export const RING_ACK_RAMP_TARGET = 18;
/** With no event at all, keep creeping slowly so the ring never freezes. */
const RING_CREEP_STEP_PER_MS = 1 / 1500;
const RING_CREEP_CEILING = 32;
const RING_MAX_PERCENT = 99;

/**
 * The percentage to draw. Acknowledges the click immediately by ramping to
 * RING_ACK_RAMP_TARGET, then follows the real download progress. It never goes backwards
 * (real events can arrive out of order or reset), and never reaches 100 before "downloaded".
 */
export function resolveDownloadRingPercent(input: {
  readonly elapsedMs: number;
  readonly realPercent: number | null;
  readonly previous: number | null;
}): number {
  const elapsed = Number.isFinite(input.elapsedMs) ? Math.max(0, input.elapsedMs) : 0;
  const ramp =
    elapsed >= RING_ACK_RAMP_MS
      ? Math.min(
          RING_CREEP_CEILING,
          RING_ACK_RAMP_TARGET + (elapsed - RING_ACK_RAMP_MS) * RING_CREEP_STEP_PER_MS,
        )
      : (RING_ACK_RAMP_TARGET * elapsed) / RING_ACK_RAMP_MS;
  const real =
    typeof input.realPercent === "number" && Number.isFinite(input.realPercent)
      ? Math.max(0, Math.min(RING_MAX_PERCENT, input.realPercent))
      : 0;
  const previous = typeof input.previous === "number" ? input.previous : 0;
  return Math.max(previous, Math.min(RING_MAX_PERCENT, Math.max(ramp, real)));
}
