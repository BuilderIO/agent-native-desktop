import * as Electron from "electron";
import { localAppOrigin } from "../preview/customAppOrigin.ts";

export const webPreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webviewTag: false,
};

let nextPartition = 0;

export function createLocalTab(origin: string, preload?: string) {
  if (localAppOrigin(origin) !== origin) throw new Error("Expected a loopback origin.");
  // Cookies ignore ports. A replacement server must never receive its predecessor's cookie.
  const session = Electron.session.fromPartition(`local-tab-${++nextPartition}`);
  const socketOrigin = origin.replace("http:", "ws:");
  session.setPermissionCheckHandler(() => false);
  session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  session.on("will-download", (event) => event.preventDefault());
  session.webRequest.onBeforeRequest(({ url }, answer) => {
    const target = URL.parse(url);
    answer({
      cancel:
        target?.origin !== origin &&
        target?.origin !== socketOrigin &&
        target?.protocol !== "data:",
    });
  });

  const view = new Electron.WebContentsView({
    webPreferences: {
      ...webPreferences,
      session,
      ...(preload ? { preload } : {}),
    },
  });
  const contents = view.webContents;
  contents.on("will-navigate", (event) => {
    if (localAppOrigin(event.url) !== origin) event.preventDefault();
  });
  contents.on("will-redirect", (event) => {
    if (event.isMainFrame && localAppOrigin(event.url) !== origin) event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  let attached: Electron.BrowserWindow | undefined;
  function detach() {
    if (attached && !attached.isDestroyed()) attached.contentView.removeChildView(view);
    attached = undefined;
  }
  return {
    view,
    detach,
    focused: () => attached?.isFocused(),
    place(window: Electron.BrowserWindow, slot: Electron.Rectangle | null) {
      if (contents.isDestroyed() || window.isDestroyed()) return detach();
      const rect = slot
        ? embeddedBounds(window, slot)
        : { ...window.getContentBounds(), x: 0, y: 0 };
      if (!(rect.width > 0 && rect.height > 0)) return detach();
      if (attached !== window) {
        detach();
        window.contentView.addChildView(view);
        attached = window;
      }
      view.setBounds(rect);
      const zoom = window.webContents.getZoomFactor();
      if (contents.getZoomFactor() !== zoom) contents.setZoomFactor(zoom);
    },
  };
}

function embeddedBounds(window: Electron.BrowserWindow, rect: Electron.Rectangle) {
  const { width, height } = window.getContentBounds();
  const zoom = window.webContents.getZoomFactor();
  const x = Math.max(0, Math.round(rect.x * zoom));
  const y = Math.max(0, Math.round(rect.y * zoom));
  return {
    x,
    y,
    width: Math.min(width, Math.round((rect.x + rect.width) * zoom)) - x,
    height: Math.min(height, Math.round((rect.y + rect.height) * zoom)) - y,
  };
}
