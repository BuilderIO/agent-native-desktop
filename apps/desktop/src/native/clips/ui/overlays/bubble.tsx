import * as Effect from "effect/Effect";
import { IconCameraOff } from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/Tooltip.tsx";
import { bridge } from "../controller.ts";
import { createPersonCutout } from "../lib/person-cutout.ts";
import {
  buildHitMask,
  createHitMaskSender,
  hitMaskCellSize,
  hitMaskContains,
  hitMaskGrid,
  type HitMask,
  type HitRect,
} from "../lib/bubble-hit-mask.ts";

type BubbleSize = "small" | "medium";
type BubbleState = { size?: BubbleSize; cameraDeviceId?: string; cutout?: boolean };

const request = (operation: string, extra: object = {}) =>
  bridge().request("bubble", { operation, ...extra });

export function Bubble() {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const hitProbeRef = useRef<HTMLCanvasElement | null>(null);
  const hitMaskSenderRef = useRef<ReturnType<typeof createHitMaskSender> | null>(null);
  const showControlsRef = useRef(false);
  const showCutoutRef = useRef(false);
  const hitMaskDirtyRef = useRef(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cutoutRef = useRef<HTMLCanvasElement>(null);
  const timer = useRef<number | null>(null);
  const drag = useRef(false);
  const dragQueue = useRef<Promise<unknown>>(Promise.resolve());
  const sizeQueue = useRef<Promise<unknown>>(Promise.resolve());
  const frame = useRef<number | null>(null);
  const [state, setState] = useState<BubbleState>({ size: "small" });
  const [showControls, setShowControls] = useState(false);
  const [ready, setReady] = useState(false);
  const [stateLoaded, setStateLoaded] = useState(false);
  const [cutoutReady, setCutoutReady] = useState(false);
  const [error, setError] = useState(false);
  const hitMaskSender = useCallback(
    () =>
      (hitMaskSenderRef.current ??= createHitMaskSender((mask) => request("hitMask", { mask }), {
        onFailed: () => {
          hitMaskDirtyRef.current = true;
        },
      })),
    [],
  );
  const computeHitMask = useCallback((canvas: HTMLCanvasElement): HitMask | null => {
    const grid = hitMaskGrid(window.innerWidth, window.innerHeight);
    const { cellWidth, cellHeight } = hitMaskCellSize(window.innerWidth, window.innerHeight, grid);
    const probe = (hitProbeRef.current ??= document.createElement("canvas"));
    probe.width = grid.cols;
    probe.height = grid.rows;
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    const box = canvas.getBoundingClientRect();
    const mirrored =
      getComputedStyle(canvas).transform !== "none" &&
      new DOMMatrix(getComputedStyle(canvas).transform).a < 0;
    const sx = 1 / cellWidth,
      sy = 1 / cellHeight;
    ctx.setTransform(
      mirrored ? -sx : sx,
      0,
      0,
      sy,
      (mirrored ? box.right : box.left) * sx,
      box.top * sy,
    );
    ctx.save();
    ctx.beginPath();
    ctx.arc(box.width / 2, box.height / 2, box.width / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(canvas, 0, 0, box.width, box.height);
    ctx.restore();
    const toRect = (el: Element): HitRect => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      return { left, top, right, bottom };
    };
    return buildHitMask({
      cols: grid.cols,
      rows: grid.rows,
      rgba: ctx.getImageData(0, 0, grid.cols, grid.rows).data,
      rects: showControlsRef.current
        ? Array.from(
            wrapperRef.current?.querySelectorAll(".bubble-close, .bubble-controls") ?? [],
            toRect,
          )
        : [],
      emptyFallback: toRect(canvas),
      emptyFallbackShape: "ellipse",
      cellWidth,
      cellHeight,
    });
  }, []);
  useEffect(() => {
    showControlsRef.current = showControls;
    hitMaskDirtyRef.current = true;
  }, [showControls]);
  useEffect(() => {
    let alive = true;
    const receive = (value: unknown) => {
      if (!alive || !value || typeof value !== "object") return;
      const data = value as BubbleState & { hover?: boolean };
      if (data.cutout !== undefined || data.cameraDeviceId !== undefined) setCutoutReady(false);
      if (data.cameraDeviceId !== undefined) {
        setError(false);
        setReady(false);
      }
      if (data.cutout === false) setCutoutReady(false);
      if (typeof data.hover === "boolean") {
        if (timer.current) window.clearTimeout(timer.current);
        if (data.hover) setShowControls(true);
        else timer.current = window.setTimeout(() => setShowControls(false), 400);
      }
      setState((current) => ({ ...current, ...data }));
    };
    const off = bridge().onCommand((command) => {
      try {
        receive(JSON.parse(command));
      } catch {
        /* Ignore unrelated commands. */
      }
    });
    void request("getState")
      .then((value) => {
        receive(value);
        if (alive) setStateLoaded(true);
      })
      .catch(() => {
        if (alive) setError(true);
      });
    return () => {
      alive = false;
      off();
    };
  }, []);

  useEffect(() => {
    if (!stateLoaded) return;
    let stopped = false;
    let stream: MediaStream | undefined;
    const stopTracks = () => {
      stopped = true;
      stream?.getTracks().forEach((track) => track.stop());
      stream = undefined;
      const video = videoRef.current;
      if (video) {
        video.pause();
        video.srcObject = null;
      }
    };
    window.addEventListener("pagehide", stopTracks);
    window.addEventListener("unload", stopTracks);
    void navigator.mediaDevices
      .getUserMedia({
        video: state.cameraDeviceId ? { deviceId: { exact: state.cameraDeviceId } } : true,
        audio: false,
      })
      .then((value) => {
        if (stopped) {
          value.getTracks().forEach((track) => track.stop());
          return;
        }
        setError(false);
        stream = value;
        const video = videoRef.current;
        if (video) {
          video.srcObject = value;
          void video.play().catch(() => setError(true));
        }
      })
      .catch(() => {
        if (!stopped) setError(true);
      });
    return () => {
      window.removeEventListener("pagehide", stopTracks);
      window.removeEventListener("unload", stopTracks);
      stopTracks();
    };
  }, [state.cameraDeviceId, stateLoaded]);

  useEffect(() => {
    if (!state.cutout || !cutoutRef.current) return;
    const abort = new AbortController();
    let raf = 0;
    let close: (() => void) | undefined;
    void createPersonCutout({ canvas: cutoutRef.current, signal: abort.signal })
      .then((cutout) => {
        if (abort.signal.aborted) {
          cutout.close();
          return;
        }
        close = () => cutout.close();
        let lastHitMaskAt = 0;
        const tick = () => {
          if (abort.signal.aborted) return;
          const video = videoRef.current;
          const canvas = cutoutRef.current;
          if (
            video &&
            canvas &&
            video.videoWidth &&
            cutout.render(
              video,
              Math.min(
                720,
                Math.round((canvas.parentElement?.clientWidth ?? 0) * window.devicePixelRatio),
              ),
            )
          ) {
            setCutoutReady(true);
            const now = performance.now();
            if (showCutoutRef.current && (hitMaskDirtyRef.current || now - lastHitMaskAt >= 100)) {
              hitMaskDirtyRef.current = false;
              lastHitMaskAt = now;
              try {
                hitMaskSender().send(computeHitMask(canvas));
              } catch {
                Effect.runFork(Effect.logWarning("Camera hit mask failed"));
              }
            }
          }
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      })
      .catch(() => {
        if (!abort.signal.aborted) Effect.runFork(Effect.logWarning("Camera cutout unavailable"));
      });
    return () => {
      abort.abort();
      cancelAnimationFrame(raf);
      close?.();
    };
  }, [state.cutout, computeHitMask, hitMaskSender]);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  const enter = () => {
    if (timer.current) window.clearTimeout(timer.current);
    setShowControls(true);
  };
  const leave = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setShowControls(false), 400);
  };
  const queue = (operation: string) => {
    dragQueue.current = dragQueue.current
      .then(() => request(operation))
      .catch(() => Effect.runFork(Effect.logWarning("Camera bubble request failed")));
  };
  const down = (event: React.PointerEvent) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("[data-no-drag]")) return;
    event.preventDefault();
    drag.current = true;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* Best effort. */
    }
    queue("dragStart");
  };
  const move = () => {
    if (!drag.current || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (drag.current) queue("dragMove");
    });
  };
  const end = (event: React.PointerEvent) => {
    if (!drag.current) return;
    drag.current = false;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* Already released. */
    }
    queue("dragEnd");
  };
  const pickSize = (size: BubbleSize) => {
    sizeQueue.current = sizeQueue.current
      .then(() => request("size", { size }))
      .then(() => setState((current) => ({ ...current, size })))
      .catch(() => Effect.runFork(Effect.logWarning("Camera bubble request failed")));
  };
  const close = () => {
    void request("close").catch(() =>
      Effect.runFork(Effect.logWarning("Camera bubble request failed")),
    );
  };
  const showCutout = !!state.cutout && cutoutReady && ready;
  useEffect(() => {
    showCutoutRef.current = showCutout;
    if (!showCutout) {
      hitMaskSender().send(null);
      return;
    }
    hitMaskDirtyRef.current = true;
    const onPointerMove = (event: PointerEvent) => {
      const mask = hitMaskSender().current();
      if (
        mask &&
        !hitMaskContains(
          mask,
          event.clientX / window.innerWidth,
          event.clientY / window.innerHeight,
        )
      )
        void request("recheckHit").catch(() => {});
    };
    window.addEventListener("pointermove", onPointerMove);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      hitMaskSender().send(null);
    };
  }, [showCutout, hitMaskSender]);
  return (
    <div
      ref={wrapperRef}
      className={`bubble-wrapper bubble-${state.size ?? "small"}`}
      onMouseEnter={enter}
      onMouseLeave={leave}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      data-path="webrtc"
      data-cutout={showCutout ? "true" : undefined}
    >
      <div className="bubble-root">
        <video
          ref={videoRef}
          className="bubble-video"
          autoPlay
          playsInline
          muted
          onPlaying={() => setReady(true)}
          style={showCutout ? { display: "none" } : undefined}
        />
        <canvas
          ref={cutoutRef}
          className="bubble-video bubble-cutout"
          style={showCutout ? undefined : { display: "none" }}
        />
        {error && <div className="bubble-error">Camera unavailable</div>}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className={`bubble-close ${showControls ? "is-visible" : ""}`}
              onClick={close}
              aria-label="Close camera"
              data-no-drag
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <path
                  d="M1 1L9 9M9 1L1 9"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </TooltipTrigger>
          <TooltipContent>Close camera</TooltipContent>
        </Tooltip>
      </div>
      <div className={`bubble-controls ${showControls ? "is-visible" : ""}`} data-no-drag>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className="bubble-control-button"
              onClick={close}
              aria-label="Turn camera off"
              data-no-drag
            >
              <IconCameraOff size={14} stroke={2} />
            </button>
          </TooltipTrigger>
          <TooltipContent>Turn camera off</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className={`bubble-dot bubble-dot-small ${state.size === "small" ? "is-active" : ""}`}
              onClick={() => pickSize("small")}
              aria-label="Small camera"
              data-no-drag
            />
          </TooltipTrigger>
          <TooltipContent>Small</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className={`bubble-dot bubble-dot-medium ${state.size === "medium" ? "is-active" : ""}`}
              onClick={() => pickSize("medium")}
              aria-label="Medium camera"
              data-no-drag
            />
          </TooltipTrigger>
          <TooltipContent>Medium</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
