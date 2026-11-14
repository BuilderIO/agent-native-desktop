// Development-only timings for an app launch: tap to first picture, and tap to a loaded page.
// Nothing is recorded or sent in release builds.
const starts = new Map<string, number>();
const STALE_MS = 10_000;

const nowMs = () => globalThis.performance?.now() ?? Date.now();

/** Called when an app is chosen, before its chat and panel exist. */
export function beginLaunch(baseUrl: string) {
  if (__DEV__) starts.set(baseUrl, nowMs());
}

/** The launch started within the last few seconds, so the panel's mount belongs to it. */
export function launchStartedAt(baseUrl: string): number | null {
  const start = starts.get(baseUrl);
  return start !== undefined && nowMs() - start <= STALE_MS ? start : null;
}

export function logLaunch(
  baseUrl: string,
  step: string,
  info: Record<string, string | number | boolean>,
) {
  if (!__DEV__) return;
  const start = launchStartedAt(baseUrl) ?? nowMs();
  const detail = Object.entries(info)
    .map(([name, value]) => `${name}=${value}`)
    .join(" ");
  console.debug(
    `[launch] ${new URL(baseUrl).pathname} ${step} +${Math.round(nowMs() - start)}ms ${detail}`,
  );
}
