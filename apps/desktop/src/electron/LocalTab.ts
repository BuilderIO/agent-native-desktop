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
  const socketOrigin = origin.replace("http:", "ws:");
  return isolatedView(
    (url) => localAppOrigin(url) === origin,
    (url) => url.origin === origin || url.origin === socketOrigin || url.protocol === "data:",
    preload,
  );
}

const dashboard = "https://www.worldmonitor.app";
const api = "https://api.worldmonitor.app";
export const worldMonitorUrl = dashboard + "/dashboard";
const resources = new Set([
  dashboard,
  api,
  "https://maps.worldmonitor.app",
  "https://tiles.openfreemap.org",
  "https://protomaps.github.io",
]);

export function worldMonitorRequest(url: URL, method: string) {
  if (url.protocol === "data:") return true;
  if (url.protocol === "blob:") return url.origin === dashboard;
  if (url.protocol !== "https:" || url.username || url.password || !resources.has(url.origin))
    return false;
  // Public dashboard data needs an anonymous session. Account and telemetry endpoints stay outside this guest.
  return (
    method === "GET" ||
    method === "HEAD" ||
    method === "OPTIONS" ||
    (method === "POST" && url.origin === api && url.pathname === "/api/wm-session")
  );
}

export function createWorldMonitorTab() {
  return isolatedView((url) => {
    const target = URL.parse(url);
    return (
      target?.origin === dashboard &&
      target.pathname === "/dashboard" &&
      !target.username &&
      !target.password
    );
  }, worldMonitorRequest);
}

function isolatedView(
  canNavigate: (url: string) => boolean,
  allow: (url: URL, method: string) => boolean,
  preload?: string,
) {
  // Cookies ignore ports. A replacement server must never receive its predecessor's cookie.
  const session = Electron.session.fromPartition(`local-tab-${++nextPartition}`);
  session.setPermissionCheckHandler(() => false);
  session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  session.on("will-download", (event) => event.preventDefault());
  session.webRequest.onBeforeRequest(({ url, method, resourceType }, answer) => {
    const target = URL.parse(url);
    answer({
      cancel:
        !target || !allow(target, method) || (resourceType === "mainFrame" && !canNavigate(url)),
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
    if (!canNavigate(event.url)) event.preventDefault();
  });
  contents.on("will-redirect", (event) => {
    if (event.isMainFrame && !canNavigate(event.url)) event.preventDefault();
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
