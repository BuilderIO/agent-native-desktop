import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schedule from "effect/Schedule";
import * as Electron from "electron";

type BubbleSize = "small" | "medium";
type HitMask = { cols: number; rows: number; bits: number[] };
type Point = { x: number; y: number };

export function createBubbleHost(options: {
  window(): Electron.BrowserWindow | undefined;
  cameraDeviceId(): string | undefined;
  cutout(): boolean;
  close(): void;
  loadSize(): Promise<BubbleSize>;
  saveSize(size: BubbleSize): Promise<void>;
  notify(state: { hover: boolean }): void;
}) {
  let size: BubbleSize = "small";
  let sizeTail: Promise<unknown> = Promise.resolve();
  let mask: HitMask | null = null;
  let dragging: { cursor: Point; origin: Point } | undefined;
  let ignored = false;
  let hover = false;
  const startPoll = () =>
    Effect.runFork(Effect.sync(check).pipe(Effect.repeat(Schedule.spaced("50 millis"))));
  let poll: ReturnType<typeof startPoll> | undefined;
  const check = () => {
    const window = options.window();
    if (!window || window.isDestroyed()) return;
    const bounds = window.getBounds();
    const cursor = Electron.screen.getCursorScreenPoint();
    const x = cursor.x - bounds.x,
      y = cursor.y - bounds.y;
    const inside = x >= 0 && y >= 0 && x < bounds.width && y < bounds.height;
    let hit = inside;
    if (inside && mask) {
      const col = Math.min(mask.cols - 1, Math.floor((x * mask.cols) / bounds.width));
      const row = Math.min(mask.rows - 1, Math.floor((y * mask.rows) / bounds.height));
      const index = row * mask.cols + col;
      hit = !!((mask.bits[index >> 3] ?? 0) & (1 << (index & 7)));
    }
    const nextIgnored = !!mask && !hit && !dragging;
    if (nextIgnored !== ignored) {
      ignored = nextIgnored;
      window.setIgnoreMouseEvents(ignored, { forward: true });
    }
    if (hover !== hit) {
      hover = hit;
      options.notify({ hover });
    }
  };
  const stop = () => {
    if (poll) Effect.runFork(Fiber.interrupt(poll));
    poll = undefined;
    mask = null;
    dragging = undefined;
    const window = options.window();
    if (window && !window.isDestroyed() && ignored) window.setIgnoreMouseEvents(false);
    ignored = false;
    hover = false;
  };
  const handle = async (payload: unknown) => {
    if (!payload || typeof payload !== "object") throw new Error("Invalid camera bubble request");
    const data = payload as Record<string, unknown>;
    const window = options.window();
    switch (data.operation) {
      case "getState":
        await sizeTail;
        size = await options.loadSize();
        return { size, cameraDeviceId: options.cameraDeviceId(), cutout: options.cutout() };
      case "size": {
        if (data.size !== "small" && data.size !== "medium")
          throw new Error("Invalid camera bubble size");
        const nextSize = data.size;
        const operation = sizeTail.then(async () => {
          await options.saveSize(nextSize);
          size = nextSize;
          if (window && !window.isDestroyed()) {
            const bounds = window.getBounds();
            const extent = size === "small" ? 216 : 288;
            const height = extent + 40;
            window.setBounds({
              x: bounds.x,
              y: bounds.y + bounds.height - height,
              width: extent,
              height,
            });
          }
        });
        sizeTail = operation.catch(() => {});
        return operation;
      }
      case "close":
        stop();
        options.close();
        return;
      case "dragStart": {
        if (!window || window.isDestroyed()) return;
        const bounds = window.getBounds();
        dragging = {
          cursor: Electron.screen.getCursorScreenPoint(),
          origin: { x: bounds.x, y: bounds.y },
        };
        check();
        return;
      }
      case "dragMove": {
        if (!dragging || !window || window.isDestroyed()) return;
        const cursor = Electron.screen.getCursorScreenPoint();
        const bounds = window.getBounds();
        const area = Electron.screen.getDisplayNearestPoint(cursor).workArea;
        const x = Math.max(
          area.x,
          Math.min(
            dragging.origin.x + cursor.x - dragging.cursor.x,
            area.x + area.width - bounds.width,
          ),
        );
        const y = Math.max(
          area.y,
          Math.min(
            dragging.origin.y + cursor.y - dragging.cursor.y,
            area.y + area.height - bounds.height,
          ),
        );
        window.setPosition(Math.round(x), Math.round(y));
        return;
      }
      case "dragEnd":
        dragging = undefined;
        check();
        return;
      case "hitMask": {
        const value = data.mask;
        if (value === null) {
          mask = null;
          if (poll) Effect.runFork(Fiber.interrupt(poll));
          poll = undefined;
          check();
          return;
        }
        if (!value || typeof value !== "object") throw new Error("Invalid camera hit mask");
        const candidate = value as HitMask;
        if (
          !Number.isInteger(candidate.cols) ||
          !Number.isInteger(candidate.rows) ||
          candidate.cols < 1 ||
          candidate.rows < 1 ||
          candidate.cols > 128 ||
          candidate.rows > 128 ||
          !Array.isArray(candidate.bits) ||
          candidate.bits.length !== Math.ceil((candidate.cols * candidate.rows) / 8) ||
          candidate.bits.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
        )
          throw new Error("Invalid camera hit mask");
        mask = candidate;
        if (!poll) poll = startPoll();
        check();
        return;
      }
      case "recheckHit":
        check();
        return;
      default:
        throw new Error("Unknown camera bubble operation");
    }
  };
  return { handle, stop };
}
