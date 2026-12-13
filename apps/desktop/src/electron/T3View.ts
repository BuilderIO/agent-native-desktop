// @effect-diagnostics nodeBuiltinImport:off -- Resolve the sandboxed guest preload alongside the desktop main bundle.
import * as NodePath from "node:path";
import * as Option from "effect/Option";
import * as Electron from "electron";

import { LAUNCHER_T3_WINDOW_CHANNEL } from "../ipc/channels.ts";
import { localAppOrigin } from "../preview/customAppOrigin.ts";
import { closeGuest as closeGuestContents } from "../window/WorkspaceAppClose.ts";
import { parseWebExternalUrl } from "./ElectronShell.ts";
import { isBackgroundProof, registerAuxiliaryWindow } from "./ElectronWindow.ts";
import { hostAppearance, type GuestTheme } from "./T3Appearance.ts";
import type { createT3AppearanceStore } from "./T3AppearanceStore.ts";

const webPreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webviewTag: false,
};

let nextPartition = 0;

function createGuest(origin: string) {
  // Cookies ignore ports. A replacement server must never receive its predecessor's cookie.
  const session = Electron.session.fromPartition(`t3-${++nextPartition}`);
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
      preload: NodePath.join(__dirname, "t3-appearance-preload.cjs"),
    },
  });
  const contents = view.webContents;
  contents.on("will-navigate", (event) => {
    if (localAppOrigin(event.url) !== origin) event.preventDefault();
  });
  contents.on("will-redirect", (event) => {
    if (event.isMainFrame && localAppOrigin(event.url) !== origin) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    const safe = parseWebExternalUrl(url);
    if (Option.isSome(safe)) {
      const target = new URL(safe.value);
      if (!target.username && !target.password && target.origin !== origin)
        void Electron.shell.openExternal(target.href).catch(() => {});
    }
    return { action: "deny" };
  });
  return view;
}

async function pair(contents: Electron.WebContents, origin: string, credential: string) {
  // Electron prints failed navigation URLs, including their fragments, even on a caught rejection.
  const response = await contents.session.fetch(`${origin}/api/auth/browser-session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    redirect: "error",
    body: JSON.stringify({ credential }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok || (await response.json()).authenticated !== true)
    throw new Error("T3 pairing failed.");
  await contents.loadURL(origin);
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

export function createT3View(appearance: Pick<ReturnType<typeof createT3AppearanceStore>, "bind">) {
  let guest:
    | {
        url: string;
        view: Electron.WebContentsView;
        ready: Promise<void>;
        loaded: boolean;
        theme: GuestTheme;
      }
    | undefined;
  let embedded:
    | { window: Electron.BrowserWindow; rect: Electron.Rectangle; theme: GuestTheme }
    | undefined;
  let attached: Electron.BrowserWindow | undefined;
  let popup: Electron.BrowserWindow | undefined;
  let disposed = false;

  function reportWindow() {
    const owner = embedded?.window;
    if (owner && !owner.isDestroyed() && !owner.webContents.isDestroyed()) {
      owner.webContents.send(LAUNCHER_T3_WINDOW_CHANNEL, !!popup);
    }
  }

  function detach() {
    if (guest && attached && !attached.isDestroyed())
      attached.contentView.removeChildView(guest.view);
    attached = undefined;
  }

  function layout() {
    if (!guest || guest.view.webContents.isDestroyed()) return;
    const target = popup ? { window: popup, rect: null } : embedded;
    if (!target || target.window.isDestroyed()) return detach();
    const { window } = target;
    const rect = target.rect
      ? embeddedBounds(window, target.rect)
      : { ...window.getContentBounds(), x: 0, y: 0 };
    if (!(rect.width > 0 && rect.height > 0)) return detach();
    if (attached !== window) {
      detach();
      window.contentView.addChildView(guest.view);
      attached = window;
    }
    guest.view.setBounds(rect);
    const mode = popup ? null : (embedded?.theme ?? null);
    if (guest.loaded && guest.theme !== mode) {
      guest.view.webContents.send(hostAppearance, mode);
      guest.theme = mode;
    }
    const zoom = window.webContents.getZoomFactor();
    if (guest.view.webContents.getZoomFactor() !== zoom) guest.view.webContents.setZoomFactor(zoom);
  }

  async function closeGuest() {
    const previous = guest;
    if (!previous) return true;
    detach();
    const contents = previous.view.webContents;
    // T3 commits its debounced composer in beforeunload. Keep its binding
    // through pagehide so the final update reaches the profile before a swap.
    if (!contents.isDestroyed() && !(await closeGuestContents(contents))) {
      if (!disposed && guest === previous) layout();
      return false;
    }
    if (guest === previous) guest = undefined;
    return true;
  }

  return {
    async load(url: string): Promise<void> {
      if (disposed) throw new Error("T3 view is closed.");
      const origin = localAppOrigin(url);
      const parsed = URL.parse(url);
      const credential = new URLSearchParams(parsed?.hash.slice(1)).get("token");
      if (!origin || parsed?.pathname !== "/pair" || !credential)
        throw new Error("Invalid local T3 pairing URL.");

      while (guest) {
        if (guest.url === url && !guest.view.webContents.isDestroyed()) return guest.ready;
        if (!(await closeGuest()) || disposed) throw new Error("Unable to close local T3.");
      }
      const view = createGuest(origin);
      // Chromium resets the guest's zoom when the first document commits.
      function loaded() {
        if (guest?.view !== view) return;
        guest.loaded = true;
        guest.theme = null;
        layout();
      }
      view.webContents.on("did-finish-load", loaded);
      const ready = appearance
        .bind(view.webContents, origin)
        .then(() => {
          if (guest?.view !== view || view.webContents.isDestroyed()) return;
          return pair(view.webContents, origin, credential);
        })
        .catch(async () => {
          if (guest?.view === view) await closeGuest();
          throw new Error("Unable to open local T3.");
        });
      guest = { url, view, ready, loaded: false, theme: null };
      layout();
      await ready;
      if (guest?.view === view && !guest.loaded) loaded();
    },
    bounds(
      owner: Electron.WebContents,
      rect: Electron.Rectangle | null,
      theme: GuestTheme = null,
    ): void {
      if (disposed) return;
      const window = !owner.isDestroyed() && Electron.BrowserWindow.fromWebContents(owner);
      const previous = embedded?.window;
      embedded = window && rect ? { window, rect, theme } : undefined;
      if (!popup) layout();
      // A standalone shortcut can open T3 before its tab mounts, or while another tab is active.
      if (embedded && previous !== embedded.window) reportWindow();
    },
    dock(): void {
      if (!disposed && popup && !popup.isDestroyed()) popup.close();
    },
    popOut(): void {
      if (!guest || disposed) return;
      if (!popup) {
        popup = new Electron.BrowserWindow({
          title: "T3",
          width: 1200,
          height: 800,
          show: false,
          webPreferences: { ...webPreferences, session: guest.view.webContents.session },
        });
        registerAuxiliaryWindow(popup);
        popup.on("resize", layout);
        popup.once("closed", () => {
          popup = undefined;
          layout();
          reportWindow();
          if (attached?.isFocused() && !isBackgroundProof()) guest?.view.webContents.focus();
        });
        layout();
        reportWindow();
      }
      if (!isBackgroundProof()) {
        if (popup.isMinimized()) popup.restore();
        popup.show();
        popup.focus();
        guest.view.webContents.focus();
      }
    },
    dispose() {
      disposed = true;
      const closing = closeGuest();
      embedded = undefined;
      popup?.destroy();
      return closing;
    },
  };
}
