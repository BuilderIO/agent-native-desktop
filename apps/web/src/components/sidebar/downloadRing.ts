import { resolveDownloadRingPercent } from "./desktopUpdateRing";

/**
 * The ring's number, and whether it has one yet. Before the app reports received bytes there is no
 * percentage to show — the icon animates instead, so the click is visibly acknowledged without
 * promising a speed the download cannot keep (Steve, 11/5 11:40: the first 25% used to race ahead
 * and then stall). Nothing is remembered here: the number is exactly what the updater reported.
 */
export function readDownloadRing({
  active,
  realPercent,
}: {
  readonly active: boolean;
  readonly realPercent: number | null;
}): { readonly percent: number; readonly indeterminate: boolean } {
  const percent = active ? resolveDownloadRingPercent(realPercent) : 0;
  return { percent, indeterminate: active && percent <= 0 };
}
