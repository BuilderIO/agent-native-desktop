import type { WebContents } from "electron";
import type { EditorContent } from "@t3tools/contracts";

// Serialized once into a direct editor frame. All content travels as structured
// data on the port, never as script, clipboard writes or access to Electron.
function installDrawing(origin: string, url: string) {
  if (window.parent === window || location.href !== url) return;
  const ready = () => window.parent.postMessage({ channel: "excalidraw:ready" }, origin);
  let port: MessagePort | undefined;
  let target: string | null = null;
  let visible = false;
  const board = () => document.querySelector<HTMLElement>(".excalidraw");
  const available = () =>
    visible && !document.hidden && location.href === url && !!board()?.querySelector("canvas");
  const refresh = () => {
    // @effect-diagnostics-next-line cryptoRandomUUID:off -- Serialized guest code runs in an isolated browser frame without Effect.
    target = available() ? crypto.randomUUID() : null;
    port?.postMessage({ type: "canvas", target });
  };

  function aimAtBoard() {
    const root = board();
    if (!root || document.querySelector(".Modal, .excalidraw-wysiwyg")) return;
    const clientY = innerHeight * 0.74;
    let clientX = innerWidth / 2;
    let canvas = document.elementFromPoint(clientX, clientY);
    // The empty board can put the welcome menu over the paste point.
    if (!(canvas instanceof HTMLCanvasElement) && canvas?.closest(".welcome-screen-center")) {
      for (const x of [innerWidth / 4, (innerWidth * 3) / 4]) {
        clientX = x;
        canvas = document.elementFromPoint(x, clientY);
        if (canvas instanceof HTMLCanvasElement) break;
      }
    }
    if (!(canvas instanceof HTMLCanvasElement) || !root.contains(canvas)) return;
    root.focus({ preventScroll: true });
    canvas.dispatchEvent(
      new PointerEvent("pointermove", { clientX, clientY, bubbles: true, pointerType: "mouse" }),
    );
    return canvas;
  }

  function create(elements: (typeof EditorContent.Type)["elements"]) {
    const canvas = aimAtBoard();
    if (!canvas) return;
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      JSON.stringify({
        type: "excalidraw-api/clipboard",
        elements: elements.map((element) => {
          const { type, x, y, color, width, height, text } = element;
          if (type === "arrow") {
            return {
              type,
              x,
              y,
              strokeColor: color,
              endArrowhead: "arrow",
              points: [
                [0, 0],
                [width, height],
              ],
            };
          }
          return type === "text"
            ? {
                type,
                x,
                y,
                text,
                strokeColor: color,
                fontSize: Math.max(
                  8,
                  Math.min(256, Math.round(height / 1.25 / (text?.split("\n").length ?? 1))),
                ),
              }
            : {
                type,
                x,
                y,
                width,
                height,
                strokeColor: color,
                backgroundColor: color,
                fillStyle: "solid",
              };
        }),
      }),
    );
    const paste = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
    canvas.dispatchEvent(paste);
    return paste;
  }

  // Native paste looks up the last pointer position, even for a keyboard shortcut.
  window.addEventListener(
    "paste",
    (event) => {
      const root = board();
      if (
        event.defaultPrevented ||
        !available() ||
        !root ||
        document.activeElement !== root ||
        !root.querySelector(".welcome-screen-center:hover")
      )
        return;
      aimAtBoard();
    },
    true,
  );

  // The sandbox blocks new windows. Keep drawing state and library callback parameters
  // inside the frame. The shell decides which destinations it can open externally.
  window.addEventListener("click", (event) => {
    if (!port || !event.isTrusted || event.defaultPrevented || !available()) return;
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (
      target &&
      (button?.matches('[data-testid="paste"]') ||
        button
          ?.querySelector(".context-menu-item__shortcut")
          ?.textContent?.match(/^(Cmd|Ctrl)\+V$/i))
    ) {
      port.postMessage({ type: "paste", target });
      return;
    }
    const link = event.target instanceof Element ? event.target.closest("a[target]") : null;
    if (
      link instanceof HTMLAnchorElement &&
      !link.hasAttribute("download") &&
      link.protocol === "https:" &&
      (link.hostname.endsWith(".excalidraw.com") ||
        ["github.com", "x.com", "discord.gg"].includes(link.hostname)) &&
      (link.target === "_blank" || link.target === "_excalidraw_libraries")
    ) {
      event.preventDefault();
      port.postMessage({ type: "openLink", url: link.origin + link.pathname });
    }
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.origin !== origin) return;
    if (event.data?.channel === "excalidraw:probe") return ready();
    if (event.data?.channel !== "agent-native:editor" || !event.ports[0]) return;
    port?.close();
    const connection = event.ports[0];
    port = connection;
    connection.onmessage = ({ data }) => {
      if (data?.type !== "createContent" || port !== connection) return;
      const result = (ok: boolean) =>
        connection.postMessage({ type: "editResult", id: data.id, ok }, []);
      // @effect-diagnostics-next-line globalDate:off -- The host and isolated frame compare wall-clock expiry.
      if (!target || data.target !== target || !(Date.now() < data.expires) || !available())
        return result(false);
      target = null;
      const paste = create(data.elements);
      // Excalidraw prevents the default only after its asynchronous native paste.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const applied = paste?.defaultPrevented === true && available();
          if (applied)
            board()?.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "@",
                code: "Digit2",
                shiftKey: true,
                bubbles: true,
                cancelable: true,
              }),
            );
          result(applied);
          refresh();
        }),
      );
    };
    refresh();
  });
  if (!board()?.querySelector("canvas")) {
    const mounted = new MutationObserver(() => {
      if (!board()?.querySelector("canvas")) return;
      mounted.disconnect();
      refresh();
    });
    mounted.observe(document.body, { subtree: true, childList: true });
  }
  new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting === true;
    refresh();
  }).observe(document.documentElement);
  // Opening a file can replace a board without changing the frame URL.
  for (const event of [
    "pointerdown",
    "keydown",
    "change",
    "drop",
    "paste",
    "storage",
    "hashchange",
    "visibilitychange",
  ]) {
    window.addEventListener(
      event,
      (e) => {
        if (e.isTrusted) refresh();
      },
      true,
    );
  }
  ready();
}

export function isDrawingUrl(origin: string, url: string) {
  return (
    url === "https://excalidraw.com/" ||
    url === new URL(origin).protocol + "//excalidraw.artcraft.invalid/"
  );
}

// Read transient user activation from the shell and recheck focus after the async boundary.
export async function allowDrawingCopy(contents: WebContents, url: string) {
  const frame = contents.focusedFrame;
  if (!frame || frame.parent !== contents.mainFrame || frame.url !== url || !contents.isFocused())
    return false;
  const active = await contents.mainFrame.executeJavaScript("navigator.userActivation.isActive");
  return (
    active === true &&
    !contents.isDestroyed() &&
    contents.isFocused() &&
    contents.focusedFrame === frame &&
    frame.url === url
  );
}

export function excalidrawGuestScript(origin: string, url: string) {
  if (!isDrawingUrl(origin, url)) return;
  return `(${installDrawing.toString()})(${JSON.stringify(origin)},${JSON.stringify(url)})`;
}
