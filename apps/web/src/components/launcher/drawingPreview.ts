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

export async function copyWebsiteDrawing(
  website: HTMLIFrameElement,
  preview: HTMLIFrameElement,
  confirm: () => Promise<boolean> | undefined,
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
  const check = () => exchange(preview, local, { action: "empty" });
  const initial = await check();
  if (initial !== true) return initial === "occupied" ? "occupied" : false;
  if (!current() || !(await confirm()) || !current()) return;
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
  loaded?: () => void,
) {
  const origin = window.location.protocol + "//excalidraw.artcraft.invalid";
  const shown = () => frame.isConnected && frame.src === origin + "/";
  const current = () => shown() && !signal.aborted;
  if (!current()) return;
  const cancel = () =>
    frame.contentWindow?.postMessage({ channel: "excalidraw:cancel-reload" }, origin);
  signal.addEventListener("abort", cancel, { once: true });
  // A load that lands after a newer Get cancelled the wait still replaced the frame's document,
  // so it settles its changes. Only the readiness handoff below belongs to this wait.
  frame.addEventListener(
    "load",
    () => {
      signal.removeEventListener("abort", cancel);
      if (!shown()) return;
      loaded?.();
      if (signal.aborted) return;
      const receive = (event: MessageEvent) => {
        if (
          !current() ||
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
    },
    { once: true },
  );
  frame.contentWindow?.postMessage({ channel: "excalidraw:reload-saved" }, origin);
}
