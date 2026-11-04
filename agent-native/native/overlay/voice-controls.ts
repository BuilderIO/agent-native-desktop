import * as NodeCrypto from "node:crypto";

export type VoiceControlAction = "cancel" | "finish";
type Rect = { x: number; y: number; width: number; height: number };
type Navigation = { preventDefault(): void; url?: string; isMainFrame?: boolean };
type Listener = (event: Navigation, url?: string) => void | Promise<void>;
export interface VoiceControlWindow {
  webContents: {
    executeJavaScript(code: string): Promise<unknown>;
    on(event: "will-navigate", listener: Listener): unknown;
    removeListener(event: "will-navigate", listener: Listener): unknown;
    setWindowOpenHandler(handler: () => { action: "deny" }): void;
  };
  getBounds(): Rect;
  isDestroyed(): boolean;
  setIgnoreMouseEvents(value: boolean, options?: { forward: boolean }): void;
}

/** Only the current local document's two recording controls receive mouse input. */
export function createVoiceOverlayControls(options: {
  cursor(): { x: number; y: number };
  action(action: VoiceControlAction): Promise<void>;
  onError(error: unknown): void;
  schedule?: (tick: () => void) => () => void;
}) {
  let window: VoiceControlWindow | undefined;
  let urls: Record<VoiceControlAction, string> | undefined;
  let generation = 0;
  let armed = false;
  let busy = false;
  let stopped = false;
  let ignored = true;
  let stopPoll: (() => void) | undefined;
  let rectangles: Rect[] = [];
  function ignore(value: boolean) {
    if (ignored === value) return;
    ignored = value;
    if (window && !window.isDestroyed()) window.setIgnoreMouseEvents(value, { forward: true });
  }
  function invalidate() {
    generation++;
    urls = undefined;
    armed = false;
    rectangles = [];
    stopPoll?.();
    stopPoll = undefined;
    ignore(true);
  }
  function tick() {
    if (window?.isDestroyed()) return invalidate();
    if (!window || !armed || busy) return ignore(true);
    try {
      const bounds = window.getBounds();
      const point = options.cursor();
      const x = point.x - bounds.x;
      const y = point.y - bounds.y;
      ignore(
        !rectangles.some(
          (rect) =>
            x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height,
        ),
      );
    } catch (error) {
      invalidate();
      options.onError(error);
    }
  }
  const navigate: Listener = (event, legacyUrl) => {
    event.preventDefault();
    if (!armed || busy || stopped || event.isMainFrame === false || !window || window.isDestroyed())
      return;
    const url = event.url ?? legacyUrl;
    const action =
      urls && (Object.keys(urls) as VoiceControlAction[]).find((key) => urls?.[key] === url);
    if (!action) return;
    const version = generation;
    busy = true;
    ignore(true);
    return Promise.resolve()
      .then(() => {
        if (stopped || version !== generation || !armed) return;
        return options.action(action);
      })
      .catch((error) => {
        if (stopped || version !== generation) return;
        invalidate();
        options.onError(error);
      })
      .finally(() => {
        busy = false;
        if (version === generation) tick();
      });
  };
  const schedule =
    options.schedule ??
    ((callback: () => void) => {
      const timer = setInterval(callback, 50);
      timer.unref();
      return () => clearInterval(timer);
    });
  return {
    attach(target: VoiceControlWindow) {
      invalidate();
      if (window && !window.isDestroyed())
        window.webContents.removeListener("will-navigate", navigate);
      window = target;
      ignored = true;
      target.setIgnoreMouseEvents(true, { forward: true });
      target.webContents.on("will-navigate", navigate);
      target.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    },
    document(phase: string, locked: boolean) {
      invalidate();
      if (stopped || phase !== "recording" || !locked) return undefined;
      const token = NodeCrypto.randomUUID();
      urls = {
        cancel: `agent-native-voice://control/${token}/cancel`,
        finish: `agent-native-voice://control/${token}/finish`,
      };
      return { ...urls };
    },
    invalidate,
    async arm() {
      const target = window;
      const version = generation;
      if (stopped || !urls || !target || target.isDestroyed()) return;
      const rows: unknown = await target.webContents.executeJavaScript(
        "Array.from(document.querySelectorAll('a[data-voice-action]')).map(a => { const r = a.getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height}; })",
      );
      if (stopped || version !== generation || target !== window || target.isDestroyed()) return;
      const bounds = target.getBounds();
      if (
        !Array.isArray(rows) ||
        rows.length !== 2 ||
        !rows.every((row: unknown) => {
          if (!row || typeof row !== "object") return false;
          const rect = row as Rect;
          return (
            [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
            rect.x >= 0 &&
            rect.y >= 0 &&
            rect.width > 0 &&
            rect.height > 0 &&
            rect.width <= 32 &&
            rect.height <= 32 &&
            rect.x + rect.width <= bounds.width &&
            rect.y + rect.height <= bounds.height
          );
        })
      )
        throw new Error("Voice controls unavailable");
      rectangles = rows as Rect[];
      armed = true;
      stopPoll?.();
      stopPoll = schedule(tick);
      tick();
    },
    dispose() {
      stopped = true;
      invalidate();
      if (window && !window.isDestroyed())
        window.webContents.removeListener("will-navigate", navigate);
      window = undefined;
    },
  };
}
