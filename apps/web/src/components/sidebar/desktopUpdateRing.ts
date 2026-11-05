/** The ring shows received bytes and nothing else; it holds at 99 until the app reports "downloaded". */
const RING_MAX_PERCENT = 99;

export function resolveDownloadRingPercent(realPercent: number | null): number {
  if (typeof realPercent !== "number" || !Number.isFinite(realPercent)) return 0;
  return Math.max(0, Math.min(RING_MAX_PERCENT, realPercent));
}
