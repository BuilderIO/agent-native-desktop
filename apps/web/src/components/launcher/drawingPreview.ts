// A fresh port per request keeps drawing data out of the shell's persistent editor state.
function exchange(frame: HTMLIFrameElement, origin: string, request: object) {
  return new Promise<unknown>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const finish = (result: unknown) => {
      clearTimeout(timeout);
      port1.close();
      resolve(result);
    };
    const timeout = setTimeout(() => finish(false), 4000);
    port1.onmessage = (event) => finish(event.data);
    try {
      frame.contentWindow?.postMessage({ channel: "excalidraw:preview", ...request }, origin, [
        port2,
      ]);
    } catch {
      finish(false);
    }
  });
}

function probeLocalBoard(
  frame: HTMLIFrameElement,
  origin: string,
  signal: AbortSignal,
  ready: () => void,
) {
  const receive = (event: MessageEvent) => {
    if (
      signal.aborted ||
      event.source !== frame.contentWindow ||
      event.origin !== origin ||
      event.data?.channel !== "excalidraw:preview-ready"
    )
      return;
    window.removeEventListener("message", receive);
    ready();
  };
  window.addEventListener("message", receive, { signal });
  frame.contentWindow?.postMessage({ channel: "excalidraw:preview-probe" }, origin);
}

export async function copyWebsiteDrawing(
  website: HTMLIFrameElement,
  preview: HTMLIFrameElement,
  confirm: (() => Promise<boolean> | undefined) | undefined,
  isCurrent: () => boolean = () => true,
) {
  const local = window.location.protocol + "//excalidraw.artcraft.invalid";
  const current = () =>
    isCurrent() &&
    website.isConnected &&
    website.src === "https://excalidraw.com/" &&
    preview.src === local + "/" &&
    preview.getClientRects().length > 0;
  if (!current()) return;
  // The local iframe can have layout before its IntersectionObserver sees the switch.
  if (confirm) {
    const controller = new AbortController();
    const ready = await new Promise<boolean>((resolve) => {
      const finish = (result: boolean) => {
        clearTimeout(timer);
        controller.abort();
        resolve(result);
      };
      const timer = setTimeout(() => finish(false), 4000);
      probeLocalBoard(preview, local, controller.signal, () => finish(true));
    });
    if (!current()) return;
    if (!ready) return false;
  }
  const check = () => exchange(preview, local, { action: "empty" });
  const initial = await check();
  if (initial !== true) return initial === "occupied" ? "occupied" : false;
  if (!current()) return;
  // Automatic handoff already checked the website. For a manual copy, check
  // only occupancy before consent. The drawing itself stays in the guest.
  if (confirm) {
    const source = await drawingIsEmpty(website);
    if (!current()) return;
    if (source === true) return "empty";
    if (source !== "occupied") return false;
    if (!(await confirm()) || !current()) return;
  }
  const empty = await check();
  if (!current() || empty !== true) return empty === "occupied" ? "occupied" : false;
  const drawing = await exchange(website, "https://excalidraw.com", { action: "read" });
  if (!current() || typeof drawing !== "string") return false;
  return exchange(preview, local, { action: "insert", drawing });
}

// Check for a blank board separately. An unanswered message or an in-progress
// edit must never be mistaken for an empty scene.
export function drawingIsEmpty(frame: HTMLIFrameElement) {
  const local = window.location.protocol + "//excalidraw.artcraft.invalid";
  if (frame.src !== "https://excalidraw.com/" && frame.src !== local + "/") return false;
  return exchange(frame, frame.src.slice(0, -1), { action: "empty" });
}

// The old guest may still be sending readiness events. Only acknowledge the
// replacement after its own load and a fresh probe, on this exact local frame.
export function reloadSavedDrawing(
  frame: HTMLIFrameElement,
  signal: AbortSignal,
  ready: () => void,
  loadedAfterCancel: () => void,
) {
  const origin = window.location.protocol + "//excalidraw.artcraft.invalid";
  const shown = () => frame.isConnected && frame.src === origin + "/";
  const current = () => shown() && !signal.aborted;
  if (!current()) return;
  // The guest declines a reload that would lose an edit. Only one that announced it is navigating
  // can still land after this wait is cancelled, and only that one may settle changes late.
  let started = false;
  const announced = (event: MessageEvent) => {
    if (
      event.source === frame.contentWindow &&
      event.origin === origin &&
      event.data?.channel === "excalidraw:reload-started"
    )
      started = true;
  };
  const stop = new AbortController();
  window.addEventListener("message", announced, { signal: stop.signal });
  const onLoad = () => {
    stop.abort();
    signal.removeEventListener("abort", cancel);
    if (!shown() || (signal.aborted && !started)) return;
    if (signal.aborted) return loadedAfterCancel();
    // A load can precede the new board's first paint. Keep the change pending
    // until the board answers, unless another Get supersedes this wait.
    const superseded = () => {
      if (shown()) loadedAfterCancel();
    };
    signal.addEventListener("abort", superseded, { once: true });
    probeLocalBoard(frame, origin, signal, () => {
      signal.removeEventListener("abort", superseded);
      if (current()) ready();
    });
  };
  const cancel = () => {
    frame.contentWindow?.postMessage({ channel: "excalidraw:cancel-reload" }, origin);
    if (started) return;
    stop.abort();
    frame.removeEventListener("load", onLoad);
  };
  signal.addEventListener("abort", cancel, { once: true });
  frame.addEventListener("load", onLoad, { once: true });
  frame.contentWindow?.postMessage({ channel: "excalidraw:reload-saved" }, origin);
}
