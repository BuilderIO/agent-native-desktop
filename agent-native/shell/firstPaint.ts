/**
 * Fixed guest-side probe with no URL or user input. A buffered paint observer
 * replays a first-paint that already happened (including before dom-ready) and
 * then waits for one; it never reads readyState or the DOM and never uses
 * requestAnimationFrame, which occluded windows throttle.
 */
export const FIRST_PAINT_SCRIPT = `(() => new Promise((resolve) => {
  if (typeof performance === "undefined" || typeof PerformanceObserver === "undefined") {
    resolve(false);
    return;
  }
  const painted = () =>
    performance.getEntriesByType("paint").some((entry) => entry.name === "first-paint");
  if (painted()) {
    resolve(true);
    return;
  }
  let observer;
  let timer;
  const finish = (value) => {
    clearTimeout(timer);
    try {
      observer?.disconnect();
    } catch {}
    resolve(value);
  };
  timer = setTimeout(() => finish(false), 15000);
  try {
    observer = new PerformanceObserver((list) => {
      if (list.getEntries().some((entry) => entry.name === "first-paint")) finish(true);
    });
    observer.observe({ type: "paint", buffered: true });
  } catch {
    finish(false);
    return;
  }
  if (painted()) finish(true);
}))()`;
