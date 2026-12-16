import { observeResize } from "~/lib/observeResize";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { gitTab, type GitDesktopStatus } from "./gitDesktopClient";

function modifiers(e: Pick<MouseEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">) {
  return [
    e.altKey && "alt",
    e.ctrlKey && "control",
    e.metaKey && "meta",
    e.shiftKey && "shift",
  ].filter(Boolean);
}

// Keep the fork's privileged Electron renderer in its own process. The host only
// displays its frames and forwards input while the tab has focus.
export function GitDesktopViewport({
  visible,
  onStatus,
  onFailure,
}: {
  visible: boolean;
  onStatus: (state: GitDesktopStatus) => void;
  onFailure: (error: string) => void;
}) {
  const gt = useGT();
  const ref = useRef<HTMLCanvasElement>(null);
  const [painted, setPainted] = useState(false);
  const [connected, setConnected] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the lifetime of the offscreen child for this mounted tab.
  useEffect(() => {
    let live = true;
    let opened = false;
    void Promise.resolve()
      .then(async () => {
        if (!live) return;
        const reply = await gitTab({ type: "open" });
        opened = true;
        if (!live) {
          void gitTab({ type: "close" }).catch(() => {});
          return;
        }
        if (reply.git) onStatus(reply.git);
        setConnected(true);
      })
      .catch((error: unknown) => {
        if (live) onFailure(String(error));
      });
    return () => {
      live = false;
      if (opened) void gitTab({ type: "close" }).catch(() => {});
    };
  }, [onStatus, onFailure]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the native viewport with tab visibility and size.
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !visible || !connected) return;
    let live = true;
    let timer = 0;
    const failed = (error: unknown) => {
      if (live) onFailure(String(error));
    };
    const send = (params: Record<string, unknown>) => {
      void gitTab(params).catch(failed);
    };
    const resize = observeResize(canvas, () => {
      const { clientWidth: w, clientHeight: h } = canvas;
      if (!w || !h) return;
      const scale = Math.min(4096 / w, 3072 / h, Math.max(1, 760 / w, 450 / h));
      send({ type: "size", width: Math.round(w * scale), height: Math.round(h * scale) });
    });
    const start = Date.now();
    let received = false;
    async function paint(target: HTMLCanvasElement) {
      const result = await gitTab({ type: "frame" });
      if (!live) return;
      const frame = result.gitResult?.frame;
      if (typeof frame === "string" && frame) {
        const image = new Image();
        image.src = "data:image/jpeg;base64," + frame;
        await image.decode();
        if (!live) return;
        if (target.width !== image.naturalWidth) target.width = image.naturalWidth;
        if (target.height !== image.naturalHeight) target.height = image.naturalHeight;
        target.getContext("2d")?.drawImage(image, 0, 0);
        received = true;
        setPainted(true);
      } else if (!received && Date.now() - start > 30000) {
        throw new Error("GitHub Desktop did not finish opening.");
      }
      timer = window.setTimeout(() => void paint(target).catch(failed), 32);
    }
    const point = (e: MouseEvent) => {
      const box = canvas.getBoundingClientRect();
      const scale = Math.min(
        4096 / box.width,
        3072 / box.height,
        Math.max(1, 760 / box.width, 450 / box.height),
      );
      return {
        x: Math.round((e.clientX - box.left) * scale),
        y: Math.round((e.clientY - box.top) * scale),
        modifiers: modifiers(e),
      };
    };
    let lastDown = -Infinity;
    let lastX = 0;
    let lastY = 0;
    let clickCount = 1;
    const mouse = (e: PointerEvent) => {
      if (e.type === "pointerdown") {
        clickCount =
          e.timeStamp - lastDown < 450 &&
          Math.abs(e.clientX - lastX) < 5 &&
          Math.abs(e.clientY - lastY) < 5
            ? 2
            : 1;
        lastDown = e.timeStamp;
        lastX = e.clientX;
        lastY = e.clientY;
        canvas.focus();
        canvas.setPointerCapture(e.pointerId);
      }
      const type =
        e.type === "pointerdown" ? "mouseDown" : e.type === "pointermove" ? "mouseMove" : "mouseUp";
      const coords = point(e);
      if (e.buttons & 1) coords.modifiers.push("leftButtonDown");
      send({
        ...coords,
        type,
        button: e.button === 2 ? "right" : e.button === 1 ? "middle" : "left",
        clickCount,
      });
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      send({ ...point(e), type: "mouseWheel", deltaX: -e.deltaX, deltaY: -e.deltaY });
    };
    const keyboard = (e: KeyboardEvent) => {
      if (e.isComposing || e.key === "Dead") return;
      const key = e.key.toLowerCase();
      if (e.metaKey && ["q", "w", ",", "t", "n"].includes(key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.metaKey && ["a", "c", "x", "v", "z", "y"].includes(key)) {
        if (e.type === "keydown")
          send({ type: "edit", key: key === "z" && e.shiftKey ? "y" : key });
        return;
      }
      const keyCode = e.key.replace(/^Arrow/, "").replace(/^ $/, "Space");
      send({ type: e.type === "keydown" ? "keyDown" : "keyUp", keyCode, modifiers: modifiers(e) });
      if (
        e.type === "keydown" &&
        !e.metaKey &&
        !e.ctrlKey &&
        (e.key.length === 1 || e.key === "Enter")
      )
        send({ type: "char", keyCode: e.key === "Enter" ? "\r" : e.key, modifiers: modifiers(e) });
    };
    const abort = new AbortController();
    const options = { signal: abort.signal };
    canvas.addEventListener("pointerdown", mouse, options);
    canvas.addEventListener("pointerup", mouse, options);
    canvas.addEventListener("pointermove", mouse, options);
    canvas.addEventListener("wheel", wheel, { ...options, passive: false });
    canvas.addEventListener("keydown", keyboard, options);
    canvas.addEventListener("keyup", keyboard, options);
    canvas.addEventListener("compositionend", (e) => send({ type: "text", text: e.data }), options);
    canvas.addEventListener("contextmenu", (e) => e.preventDefault(), options);
    void paint(canvas).catch(failed);
    return () => {
      live = false;
      abort.abort();
      resize();
      window.clearTimeout(timer);
      send({ type: "hide" });
    };
  }, [connected, visible, onFailure]);
  return (
    <div className="relative min-h-0 flex-1">
      <canvas
        ref={ref}
        aria-label={gt("GitHub Desktop")}
        className="absolute inset-0 size-full outline-none"
        tabIndex={0}
      />
      {!painted ? (
        <div
          role="status"
          className="absolute inset-0 grid place-items-center text-sm text-muted-foreground"
        >
          <T>Opening GitHub Desktop…</T>
        </div>
      ) : null}
    </div>
  );
}
