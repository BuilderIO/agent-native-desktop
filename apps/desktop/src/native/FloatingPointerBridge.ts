/**
 * Floating-overlay pointer hover. Polling the OS cursor leaves up to a tick where a click lands on
 * the app underneath (Steve: "I still cannot click X / Join / Take notes"), so the overlay's own
 * renderer reports the pointer entering or leaving its card and the window flips immediately. Only
 * windows registered here are affected, so a renderer cannot make an ordinary window click-through.
 */
export const FLOATING_POINTER_HOVER_CHANNEL = "desktop:floating-pointer-hover";
export const FLOATING_SURFACE_DRAG_CHANNEL = "desktop:floating-surface-drag";

export interface FloatingSurfaceDragPayload {
  readonly phase: "press" | "start" | "move" | "end";
  readonly dx: number;
  readonly dy: number;
}

export interface FloatingPointerWindow {
  readonly id: number;
  isDestroyed(): boolean;
  setIgnoreMouseEvents(ignore: boolean, options: { forward: boolean }): void;
  emit?(event: string, ...args: unknown[]): boolean;
}

export interface FloatingPointerBridge {
  /** Marks a window as a floating overlay; returns the unregister function. */
  readonly register: (window: FloatingPointerWindow) => () => void;
  /** Applies one hover report from `webContentsId`; false when that window is not an overlay. */
  readonly report: (webContentsId: number, inside: boolean) => boolean;
  /** Forwards one drag event from `webContentsId`; false when that window is not an overlay. */
  readonly reportDrag: (webContentsId: number, payload: FloatingSurfaceDragPayload) => boolean;
}

export function createFloatingPointerBridge(options: {
  readonly windowForWebContents: (webContentsId: number) => FloatingPointerWindow | null;
}): FloatingPointerBridge {
  const overlays = new Set<number>();
  const dragging = new Set<number>();
  return {
    register: (window) => {
      overlays.add(window.id);
      return () => {
        overlays.delete(window.id);
        dragging.delete(window.id);
      };
    },
    report: (webContentsId, inside) => {
      const window = options.windowForWebContents(webContentsId);
      if (window === null || window.isDestroyed() || !overlays.has(window.id)) return false;
      if (!inside && dragging.has(window.id)) return true;
      // `forward: true` keeps mouse-move events flowing to the renderer while it is click-through,
      // which is what lets the next enter be reported without polling.
      window.setIgnoreMouseEvents(!inside, { forward: true });
      window.emit?.("floating-hover", inside);
      return true;
    },
    reportDrag: (webContentsId, payload) => {
      const window = options.windowForWebContents(webContentsId);
      if (window === null || window.isDestroyed() || !overlays.has(window.id)) return false;
      if (payload.phase === "end") dragging.delete(window.id);
      else dragging.add(window.id);
      window.emit?.("floating-drag", payload);
      return true;
    },
  };
}

function isDragPayload(value: unknown): value is FloatingSurfaceDragPayload {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate["phase"] === "press" ||
      candidate["phase"] === "start" ||
      candidate["phase"] === "move" ||
      candidate["phase"] === "end") &&
    typeof candidate["dx"] === "number" &&
    Number.isFinite(candidate["dx"]) &&
    typeof candidate["dy"] === "number" &&
    Number.isFinite(candidate["dy"])
  );
}

/** Wires the channel to the bridge; returns the bridge the windows register with. */
export function installFloatingPointerBridge(options: {
  readonly ipcMain: {
    on(
      channel: string,
      listener: (event: { sender: { id: number } }, payload: unknown) => void,
    ): void;
  };
  readonly windowForWebContents: (webContentsId: number) => FloatingPointerWindow | null;
}): FloatingPointerBridge {
  const bridge = createFloatingPointerBridge({
    windowForWebContents: options.windowForWebContents,
  });
  options.ipcMain.on(FLOATING_POINTER_HOVER_CHANNEL, (event, inside) => {
    if (typeof inside !== "boolean") return;
    bridge.report(event.sender.id, inside);
  });
  options.ipcMain.on(FLOATING_SURFACE_DRAG_CHANNEL, (event, payload) => {
    if (!isDragPayload(payload)) return;
    bridge.reportDrag(event.sender.id, payload);
  });
  return bridge;
}
