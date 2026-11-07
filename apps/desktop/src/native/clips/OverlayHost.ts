import type { RegionGuideRect } from "./ui/overlays/region-guides.ts";
import type * as Electron from "electron";

export type OverlayMode = "countdown" | "region" | "guides" | "border" | "preparing";
export type NormalizedRegion = { x: number; y: number; width: number; height: number };
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export function normalizedRegion(value: unknown): NormalizedRegion | undefined {
  if (!object(value)) return;
  const { x, y, width, height } = value;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    ![x, y, width, height].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > 1.000001 ||
    y + height > 1.000001
  )
    return;
  return { x, y, width, height };
}
export function createRecorderOverlays(options: {
  window(mode: OverlayMode): Promise<Electron.BrowserWindow>;
  existing(mode: OverlayMode): Electron.BrowserWindow | undefined;
  display(): Electron.Display;
  hideRecorder(): void;
  showRecorder(): void;
}) {
  let pending:
    | { mode: "countdown" | "region"; resolve(value: NormalizedRegion | boolean): void }
    | undefined;
  let region: NormalizedRegion | null = null;
  let guides: RegionGuideRect[] = [];
  let generation = 0;
  let preparingGeneration = 0;
  const complete = (mode: "countdown" | "region", value: unknown) => {
    if (!pending || pending.mode !== mode) throw new Error("Recording overlay is no longer active");
    const result = mode === "region" && value !== false ? normalizedRegion(value) : value;
    if (mode === "region" ? result !== false && !result : typeof result !== "boolean")
      throw new Error("Invalid recording overlay result");
    const current = pending;
    pending = undefined;
    options.existing(mode)?.destroy();
    if (result === false) options.showRecorder();
    current.resolve(result as NormalizedRegion | boolean);
  };
  const cancel = () => {
    if (pending) complete(pending.mode, false);
  };
  function open(mode: "countdown" | "region") {
    if (pending) throw new Error("A recording overlay is already open");
    const {
      promise: result,
      resolve,
      reject,
    } = Promise.withResolvers<NormalizedRegion | boolean>();
    const entry = { mode, resolve };
    pending = entry;
    const fail = (error: unknown) => {
      if (pending !== entry) return;
      pending = undefined;
      options.existing(mode)?.destroy();
      options.showRecorder();
      reject(error);
    };
    void (async () => {
      const window = await options.window(mode);
      if (pending !== entry) {
        window.destroy();
        return;
      }
      window.setBounds(options.display().bounds);
      window.once("closed", () => {
        if (pending === entry) complete(mode, false);
      });
      window.once("unresponsive", () =>
        fail(new Error("The recording overlay stopped responding. Try again.")),
      );
      window.webContents.once("render-process-gone", () =>
        fail(new Error("The recording overlay closed unexpectedly. Try again.")),
      );
      options.hideRecorder();
      window.showInactive();
    })().catch(fail);
    return result;
  }

  return {
    open,
    complete,
    cancel,
    state() {
      // The guides window and the region border share one state feed: guides win when they are on
      // screen, because that overlay is the one asking for rects.
      return {
        rect: region,
        rects: guides.length > 0 ? guides : region ? [{ id: "capture-region", ...region }] : [],
      };
    },
    // Source clips/mod.rs show_region_guides: while a recording runs, outlines from the feature config
    // are drawn on the display (capture-excluded so they never appear in the clip).
    async showGuides(rects: RegionGuideRect[]) {
      guides = rects;
      if (rects.length === 0) {
        options.existing("guides")?.destroy();
        return;
      }
      const epoch = generation;
      const window = await options.window("guides");
      if (epoch !== generation || options.existing("guides") !== window) return;
      window.setBounds(options.display().bounds);
      window.setIgnoreMouseEvents(true);
      window.showInactive();
    },
    async showPreparing() {
      const epoch = generation;
      const attempt = ++preparingGeneration;
      const window = await options.window("preparing");
      if (
        epoch !== generation ||
        attempt !== preparingGeneration ||
        options.existing("preparing") !== window
      )
        return;
      window.setBounds(options.display().bounds);
      window.setIgnoreMouseEvents(true);
      window.showInactive();
    },
    hidePreparing() {
      preparingGeneration++;
      options.existing("preparing")?.destroy();
    },
    async showBorder(value: unknown) {
      const next = normalizedRegion(value);
      if (!next) throw new Error("Invalid recording region");
      const epoch = generation;
      region = next;
      const window = await options.window("border");
      if (epoch !== generation) {
        window.destroy();
        return;
      }
      if (options.existing("border") !== window) return;
      window.setBounds(options.display().bounds);
      window.setIgnoreMouseEvents(true);
      window.showInactive();
    },
    clear() {
      generation++;
      cancel();
      region = null;
      guides = [];
      for (const mode of ["countdown", "region", "guides", "border", "preparing"] as const)
        options.existing(mode)?.destroy();
    },
  };
}
