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

// Measured inside the page, in ms from the start of its fetch: connect (DNS/TLS), serverWait
// (request to first byte), ttfb, first paint, DOMContentLoaded, load, and the first moment its main
// thread is idle after loading (a proxy for interactive: two timer ticks on time). fetchAt is the
// epoch time the fetch began, so the host can place it against the tap.
const PAGE_TIMINGS = `(() => new Promise((resolve) => {
  const t = performance.timing;
  const fcp = performance.getEntriesByType("paint").find((e) => e.name === "first-contentful-paint");
  const started = Date.now();
  let last = started, calm = 0;
  const tick = () => {
    const now = Date.now();
    calm = now - last - 50 < 30 ? calm + 1 : 0;
    last = now;
    if (calm >= 2 || now - started > 8000) {
      resolve({
        fetchAt: t.fetchStart,
        connect: t.requestStart - t.fetchStart,
        serverWait: t.responseStart - t.requestStart,
        ttfb: t.responseStart - t.fetchStart,
        download: t.responseEnd - t.responseStart,
        fcp: fcp ? Math.round(performance.timeOrigin + fcp.startTime - t.fetchStart) : -1,
        dcl: t.domContentLoadedEventEnd - t.fetchStart,
        load: t.loadEventEnd - t.fetchStart,
        idle: now - t.fetchStart,
      });
    } else setTimeout(tick, 50);
  };
  setTimeout(tick, 50);
}))()`;

/** Development only: logs where a page's load time went, split into server and client. */
export function logPageTimings(
  baseUrl: string,
  evaluate: (expression: string) => Promise<unknown>,
) {
  if (!__DEV__) return;
  evaluate(PAGE_TIMINGS)
    .then((value) => {
      const start = launchStartedAt(baseUrl);
      const fetchAt = (value as { fetchAt?: number } | null)?.fetchAt;
      const tapAt = start === null ? null : Date.now() - (nowMs() - start);
      console.debug(
        `[launch] ${new URL(baseUrl).pathname} page-timings ${JSON.stringify(value)}${
          start === null || typeof fetchAt !== "number" || tapAt === null
            ? ""
            : ` fetchAfterTap=${Math.round(fetchAt - tapAt)}ms done +${Math.round(nowMs() - start)}ms since tap`
        }`,
      );
    })
    .catch(() => {});
}
