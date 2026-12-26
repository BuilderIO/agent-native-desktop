// oxlint-disable effecttsgo/node-builtin-import -- Resolve the sandboxed guest preload alongside the desktop main bundle.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { loadLocalGuest, type GuestRecovery } from "./GuestRecovery.ts";
import { configureGuestWrites } from "./T3GuestLinks.ts";
import { createLocalTab, webPreferences } from "./LocalTab.ts";
import * as Option from "effect/Option";
import * as Electron from "electron";

import { LAUNCHER_T3_WINDOW_CHANNEL } from "../ipc/channels.ts";
import { localAppOrigin } from "../preview/customAppOrigin.ts";
import { closeGuest as closeGuestContents } from "../window/WorkspaceAppClose.ts";
import { parseWebExternalUrl } from "./ElectronShell.ts";
import { isBackgroundProof, registerAuxiliaryWindow } from "./ElectronWindow.ts";
import { hostAppearance, type GuestTheme } from "./T3Appearance.ts";
import type { createT3AppearanceStore } from "./T3AppearanceStore.ts";
import { createT3GuestPreview } from "./T3GuestPreview.ts";

function createGuest(origin: string, storage: string | undefined) {
  const tab = createLocalTab(
    origin,
    NodePath.join(__dirname, "t3-appearance-preload.cjs"),
    storage ? { storage, headers: {} } : undefined,
  );
  const contents = tab.view.webContents;
  configureGuestWrites(contents, origin);
  contents.setWindowOpenHandler(({ url }) => {
    const safe = parseWebExternalUrl(url);
    if (Option.isSome(safe)) {
      const target = new URL(safe.value);
      if (!target.username && !target.password && target.origin !== origin)
        void Electron.shell.openExternal(target.href).catch(() => {});
    }
    return { action: "deny" };
  });
  return tab;
}

async function pair(
  contents: Electron.WebContents,
  origin: string,
  credential: string,
  signal: AbortSignal,
) {
  // Electron prints failed navigation URLs, including their fragments, even on a caught rejection.
  const response = await contents.session.fetch(`${origin}/api/auth/browser-session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    redirect: "error",
    body: JSON.stringify({ credential }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok || (await response.json()).authenticated !== true)
    throw new Error("T3 pairing failed.");
}

export function createT3View(
  appearance: Pick<ReturnType<typeof createT3AppearanceStore>, "bind">,
  storage: string,
) {
  let guest:
    | {
        url: string;
        tab: ReturnType<typeof createLocalTab>;
        ready: Promise<void>;
        opening: AbortController;
        loaded: boolean;
        theme: GuestTheme;
      }
    | undefined;
  let embedded:
    | { window: Electron.BrowserWindow; rect: Electron.Rectangle; theme: GuestTheme }
    | undefined;
  let popup: Electron.BrowserWindow | undefined;
  let disposed = false;
  const preview = createT3GuestPreview();

  function reportWindow() {
    const owner = embedded?.window;
    if (owner && !owner.isDestroyed() && !owner.webContents.isDestroyed()) {
      owner.webContents.send(LAUNCHER_T3_WINDOW_CHANNEL, !!popup);
    }
  }

  function layout() {
    if (!guest?.loaded || guest.tab.view.webContents.isDestroyed()) {
      preview.syncHostLayout(undefined, null);
      return;
    }
    const target = popup ? { window: popup, rect: null } : embedded;
    if (!target) {
      preview.syncHostLayout(undefined, null);
      return guest.tab.detach();
    }
    guest.tab.place(target.window, target.rect);
    const guestBounds = guest.tab.view.getBounds();
    preview.syncHostLayout(
      target.window,
      guestBounds.width > 0 && guestBounds.height > 0 ? guestBounds : null,
    );
    const mode = popup ? null : (embedded?.theme ?? null);
    if (guest.theme !== mode) {
      guest.tab.view.webContents.send(hostAppearance, mode);
      guest.theme = mode;
    }
  }

  async function closeGuest() {
    const previous = guest;
    if (!previous) return true;
    previous.opening.abort();
    previous.tab.detach();
    const contents = previous.tab.view.webContents;
    // T3 commits its debounced composer in beforeunload. Keep its binding
    // through pagehide so the final update reaches the profile before a swap.
    if (!contents.isDestroyed() && !(await closeGuestContents(contents))) {
      if (!disposed && guest === previous) layout();
      return false;
    }
    if (guest === previous) {
      preview.unbind();
      guest = undefined;
    }
    return true;
  }

  return {
    closeForReopen: closeGuest,
    async load(
      url: string,
      expectedClient?: string,
      {
        recovery,
        preview: temporary = false,
      }: { recovery?: GuestRecovery; preview?: boolean } = {},
    ): Promise<void> {
      if (disposed) throw new Error("T3 view is closed.");
      const origin = localAppOrigin(url);
      const parsed = URL.parse(url);
      const credential = new URLSearchParams(parsed?.hash.slice(1)).get("token");
      if (!origin || parsed?.pathname !== "/pair" || !credential)
        throw new Error("Invalid local T3 pairing URL.");

      while (guest) {
        if (guest.url === url && !guest.tab.view.webContents.isDestroyed()) return guest.ready;
        if (!(await closeGuest()) || disposed) throw new Error("Unable to close local T3.");
      }
      const opening = new AbortController();
      const tab = createGuest(origin, temporary ? undefined : storage);
      const { view } = tab;
      preview.bind(view.webContents, origin);
      // Chromium resets the guest's zoom when the first document commits.
      function loaded() {
        if (guest?.tab.view !== view) return;
        guest.loaded = true;
        guest.theme = null;
        layout();
      }

      const ready = appearance
        .bind(view.webContents, origin)
        .then(async () => {
          if (guest?.tab.view !== view || view.webContents.isDestroyed()) return;
          const { signal } = opening;
          // Keep IndexedDB and local storage, but never reuse another server's browser session.
          await tab.ready;
          if (!temporary)
            await view.webContents.session.clearStorageData({
              storages: ["cookies", "serviceworkers", "cachestorage"],
            });
          signal.throwIfAborted();
          await pair(view.webContents, origin, credential, signal);
          let expectedEntry: string | undefined;
          if (expectedClient) {
            const html = await NodeFSP.readFile(
              NodePath.join(expectedClient, "index.html"),
              "utf8",
            );
            expectedEntry = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/.exec(
              html,
            )?.[1];
            if (!expectedEntry) throw new Error("Missing T3 client entry.");
          }
          await loadLocalGuest(view.webContents, origin, {
            signal,
            requireRoot: true,
            ...(expectedEntry && { expectedEntry }),
            ...(recovery && { recovery }),
          });
        })
        .catch(async () => {
          if (!opening.signal.aborted && guest?.tab.view === view) await closeGuest();
          throw new Error("Unable to open local T3.");
        });
      guest = { url, tab, ready, opening, loaded: false, theme: null };
      layout();
      await ready;
      if (guest?.tab.view !== view || disposed) return;
      view.webContents.on("did-finish-load", loaded);
      loaded();
      // Reload the paired session once. A broken edition must not restart in a loop.
      view.webContents.once("render-process-gone", (_event, { reason }) => {
        if (disposed || guest?.tab.view !== view || reason === "clean-exit") return;
        if (!view.webContents.isDestroyed()) view.webContents.reload();
      });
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
    capture(owner: Electron.WebContents): Electron.WebContents | undefined {
      if (disposed || popup || !guest || !embedded) return undefined;
      const window = !owner.isDestroyed() && Electron.BrowserWindow.fromWebContents(owner);
      if (!window || embedded.window !== window || !guest.tab.isVisible(window)) return undefined;
      const contents = guest.tab.view.webContents;
      return contents.isDestroyed() ? undefined : contents;
    },
    popOut(): void {
      if (!guest || disposed) return;
      if (!popup) {
        popup = new Electron.BrowserWindow({
          title: "T3",
          width: 1200,
          height: 800,
          show: false,
          webPreferences: { ...webPreferences, session: guest.tab.view.webContents.session },
        });
        registerAuxiliaryWindow(popup);
        popup.on("resize", layout);
        popup.once("closed", () => {
          popup = undefined;
          layout();
          reportWindow();
          if (guest?.tab.focused() && !isBackgroundProof()) guest?.tab.view.webContents.focus();
        });
        layout();
        reportWindow();
      }
      if (!isBackgroundProof()) {
        if (popup.isMinimized()) popup.restore();
        popup.show();
        popup.focus();
        guest.tab.view.webContents.focus();
      }
    },
    dispose() {
      disposed = true;
      preview.dispose();
      const closing = closeGuest();
      embedded = undefined;
      popup?.destroy();
      return closing;
    },
  };
}
