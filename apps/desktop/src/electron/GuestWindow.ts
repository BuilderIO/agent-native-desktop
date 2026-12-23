import * as Electron from "electron";
import { isBackgroundProof, registerAuxiliaryWindow } from "./ElectronWindow.ts";
import { webPreferences, type createLocalTab } from "./LocalTab.ts";

type Tab = ReturnType<typeof createLocalTab>;

export function createGuestWindow(
  title: string,
  tab: () => Tab | undefined,
  layout: () => void,
  report: () => void,
  options?: {
    frame: Electron.BrowserWindowConstructorOptions;
    attach: (window: Electron.BrowserWindow, contents: Electron.WebContents) => void;
  },
) {
  let popup: Electron.BrowserWindow | undefined;
  return {
    get window() {
      return popup;
    },
    dock() {
      if (popup && !popup.isDestroyed()) popup.close();
    },
    show() {
      const contents = tab()?.view.webContents;
      if (!contents || contents.isDestroyed()) return;
      if (!popup) {
        const window = new Electron.BrowserWindow({
          title,
          width: 1200,
          height: 800,
          ...options?.frame,
          show: false,
          webPreferences: { ...webPreferences, session: contents.session },
        });
        popup = window;
        registerAuxiliaryWindow(window);
        window.on("resize", layout);
        options?.attach(window, contents);
        window.once("closed", () => {
          popup = undefined;
          layout();
          report();
          const current = tab();
          if (current?.focused() && !isBackgroundProof()) current.view.webContents.focus();
        });
        layout();
        report();
      }
      if (!isBackgroundProof()) {
        if (popup.isMinimized()) popup.restore();
        popup.show();
        popup.focus();
        contents.focus();
      }
    },
  };
}
