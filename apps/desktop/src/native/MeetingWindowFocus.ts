import type { BrowserWindow, Event } from "electron";

type WindowFocusEvent = "browser-window-focus" | "browser-window-blur";
type WindowFocusListener = (event: Event, window: BrowserWindow) => void;

export function observeMeetingWindowFocus(
  app: {
    on(event: WindowFocusEvent, listener: WindowFocusListener): unknown;
    removeListener(event: WindowFocusEvent, listener: WindowFocusListener): unknown;
  },
  mainWindow: () => BrowserWindow | null,
  changed: (focused: boolean) => void,
): () => void {
  // Native IPC is installed before the first main window, and macOS can recreate it.
  const focus = (_event: Event, window: BrowserWindow) => {
    if (window === mainWindow()) changed(true);
  };
  const blur = (_event: Event, window: BrowserWindow) => {
    if (window === mainWindow()) changed(false);
  };
  app.on("browser-window-focus", focus);
  app.on("browser-window-blur", blur);
  return () => {
    app.removeListener("browser-window-focus", focus);
    app.removeListener("browser-window-blur", blur);
  };
}
