import type { FloatingPointerBridge } from "./FloatingPointerBridge.ts";

/**
 * One floating meeting surface (the recording dock, or a notice) built by the host's own window
 * class so it keeps whatever else the host adds to it, plus the two things the pointer report
 * needs: an isolated preload in the sandboxed renderer, and registration as an overlay for
 * exactly as long as the window exists.
 */
export interface FloatingSurfaceWindow {
  readonly id: number;
  isDestroyed(): boolean;
  setIgnoreMouseEvents(ignore: boolean, options: { forward: boolean }): void;
  once(event: "closed", listener: () => void): void;
}

/**
 * A floating surface is focusable so its press is delivered at all, but a press on a focusable window of an
 * inactive app activates that app and can order a merely-visible main window front. Electron's `panel` type
 * adds NSWindowStyleMaskNonactivatingPanel, which delivers the press without the activation
 * (docs/api/structures/base-window-options.md, v44.10.0). A type the surface asked for is never overridden.
 */
export function floatingSurfaceWindowConfig<C extends object>(config: C, platform: string): C {
  if (platform !== "darwin" || (config as { readonly type?: string }).type !== undefined)
    return config;
  return { ...config, type: "panel" } as C;
}

export function openFloatingSurfaceWindow<
  C extends { readonly webPreferences?: object },
  W extends FloatingSurfaceWindow,
>(
  options: {
    readonly preload: string;
    readonly pointer: FloatingPointerBridge;
    readonly createWindow: (config: C) => W;
  },
  config: C,
): W {
  // The meetings package owns the window options and does not name a preload; the host adds the
  // one file that exposes `desktopBridge.native.reportFloatingHover` and nothing else. The cast is
  // this boundary: `C` is whatever window-config type the host's own factory takes.
  const composed = {
    ...config,
    webPreferences: { ...config.webPreferences, preload: options.preload },
  } as C;
  const window = options.createWindow(composed);
  const release = options.pointer.register(window);
  window.once("closed", release);
  // A window that closed while its renderer was still loading reports no more; its id can be
  // reused by the next window, and an id left registered would make that stranger an overlay.
  if (window.isDestroyed()) release();
  return window;
}
