// A loaded guest document is not yet a painted one: an editor that hydrates after its load
// event still shows a blank frame. The guest reports its first contentful paint instead.
const channel = "artcraft:paint";

// This function is serialized into each packaged guest and cannot reference module bindings.
function reportFirstPaint(origin: string) {
  if (window.parent === window) return;
  const channel = "artcraft:paint";
  const waiting = new Set<string>();
  const supported = PerformanceObserver.supportedEntryTypes?.includes("paint") ?? false;
  let painted = !supported || performance.getEntriesByName("first-contentful-paint").length > 0;
  const reply = (id: string, action: string) =>
    window.parent.postMessage({ channel, action, id }, origin);
  if (!painted) {
    const observer = new PerformanceObserver((list) => {
      if (!list.getEntriesByName("first-contentful-paint").length) return;
      painted = true;
      observer.disconnect();
      for (const id of waiting) reply(id, "painted");
      waiting.clear();
    });
    observer.observe({ type: "paint", buffered: true });
  }
  window.addEventListener("message", (event) => {
    if (
      event.origin !== origin ||
      event.source !== window.parent ||
      event.data?.channel !== channel ||
      event.data.action !== "hello"
    )
      return;
    const { id } = event.data;
    if (typeof id !== "string" || !id) return;
    if (painted) return reply(id, "painted");
    waiting.add(id);
    reply(id, "pending");
  });
}

export function framePaintScript(origin: string): string {
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${reportFirstPaint.toString()})(${target});</script>`;
}

/**
 * Calls `painted(true)` once the guest in `frame` reports its first contentful paint. A guest
 * that never answers carries no reporter, so it settles as `painted(false)` two frames after
 * load: enough to clear a visual wait, never evidence that the guest is up. Returns a cancel
 * function; a cancelled check never calls back.
 */
export function onFramePainted(
  frame: HTMLIFrameElement,
  origin: string,
  painted: (verified: boolean) => void,
  { silentMs = 2000, timeoutMs = 15_000 } = {},
): (() => void) | undefined {
  const guest = frame.contentWindow;
  if (!guest) return;
  let cancelled = false;
  const settle = (verified: boolean) => {
    if (!cancelled) painted(verified);
  };
  if (!origin || origin === "null") {
    requestAnimationFrame(() => requestAnimationFrame(() => settle(false)));
    return () => {
      cancelled = true;
    };
  }
  // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- The frame handshake runs synchronously in the browser, outside any Effect.
  const id = crypto.randomUUID();
  const done = () => {
    window.removeEventListener("message", receive);
    window.clearTimeout(silent);
    window.clearTimeout(expiry);
  };
  const silent = window.setTimeout(() => {
    done();
    requestAnimationFrame(() => requestAnimationFrame(() => settle(false)));
  }, silentMs);
  const expiry = window.setTimeout(done, timeoutMs);
  function receive(event: MessageEvent) {
    const data: unknown = event.data;
    if (event.source !== guest || event.origin !== origin || !data || typeof data !== "object")
      return;
    const reply = data as Record<string, unknown>;
    if (reply.channel !== channel || reply.id !== id) return;
    if (reply.action === "pending") window.clearTimeout(silent);
    if (reply.action !== "painted") return;
    done();
    settle(true);
  }
  window.addEventListener("message", receive);
  guest.postMessage({ channel, action: "hello", id }, origin);
  return () => {
    cancelled = true;
    done();
  };
}
