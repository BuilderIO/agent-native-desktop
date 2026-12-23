import * as Electron from "electron";
import type { LocalWebId } from "@t3tools/shared/localWebApps";
import { loadLocalGuest, type GuestRecovery } from "./GuestRecovery.ts";
import {
  LAUNCHER_LOCAL_WEB_SELECTION_CHANNEL,
  LAUNCHER_TAB_STOPPED_CHANNEL,
  LAUNCHER_T3_WINDOW_CHANNEL,
} from "../ipc/channels.ts";
import { createGuestWindow } from "./GuestWindow.ts";
import { codeServerWindow } from "./localWeb/codeServerWindow.ts";
import type { LocalWebAssistantAction } from "./LocalWebManifest.ts";
import {
  createDrawDBTab,
  drawDBUrl,
  createLocalTab,
  type LocalGuest,
  createWorldMonitorTab,
  worldMonitorUrl,
} from "./LocalTab.ts";

interface LocalServer {
  origin: string;
  url: string;
  version: string;
  // The guest keeps its browser storage here and presents this token on every request.
  guest?: LocalGuest;
  onLoaded?: (contents: Electron.WebContents) => Promise<void>;
  reviewReply?: (id: string, answer: string) => boolean;
  exited: Promise<void | string>;
  /** Asks the server this launch started, and only it, whether it still answers. */
  health?: () => Promise<"up" | "down">;
  stop(): Promise<void>;
}

type TabApp =
  | {
      id: "hyperframes" | "plannotator" | "opencode";
      start: (signal: AbortSignal) => Promise<LocalServer>;
      remove: () => Promise<void>;
    }
  | {
      id: LocalWebId;
      name: string;
      actions?: readonly LocalWebAssistantAction[];
      start: (
        signal: AbortSignal,
        forward: (selection: string, action: "inline" | "theme" | "route-comment") => boolean,
      ) => Promise<LocalServer>;
      remove: () => Promise<void>;
    }
  | {
      id: "actual-budget" | "opendaw" | "pireel";
      version?: string;
      remove?: () => Promise<void>;
      name: string;
      createView: (signal: AbortSignal) => ReturnType<typeof createLocalTab>;
      url: string;
    }
  | { id: "worldmonitor" }
  | { id: "drawdb"; profile: string };

interface TabSession {
  owner: Electron.WebContents;
  controller: AbortController;
  ready: Promise<{ version: string }>;
  tab?: ReturnType<typeof createLocalTab>;
  server?: LocalServer;
  loaded?: boolean;
  rect?: Electron.Rectangle | null;
  hidden?: boolean;
  popup?: ReturnType<typeof createGuestWindow>;
  placed?: boolean;
  preferSeparate?: boolean;
}

export function createAppTab(app: TabApp) {
  let current: TabSession | undefined;
  let closing = Promise.resolve();

  function close() {
    const session = current;
    if (!session) return closing;
    current = undefined;
    session.controller.abort();
    session.owner.removeListener("destroyed", ownerGone);
    session.owner.removeListener("render-process-gone", ownerGone);
    session.owner.removeListener("did-navigate", ownerGone);
    session.tab?.detach();
    session.popup?.window?.destroy();
    const contents = session.tab?.view.webContents;
    if (contents && !contents.isDestroyed()) contents.close();
    closing = session.ready.catch(() => {}).then(() => session.server?.stop());
    return closing;
  }
  function ownerGone() {
    void close();
  }

  function reportWindow(session: TabSession) {
    if (current === session && !session.owner.isDestroyed())
      session.owner.send(LAUNCHER_T3_WINDOW_CHANNEL, !!session.popup?.window, app.id);
  }

  function layout(session: TabSession) {
    if (current !== session) return;
    const { rect, owner, tab } = session;
    if (!tab || !session.loaded) return;
    if (session.popup?.window) return tab.place(session.popup.window, null);
    if (rect && !session.placed) {
      session.placed = true;
      if (session.preferSeparate && session.popup) return session.popup.show();
    }
    const window = rect && !owner.isDestroyed() && Electron.BrowserWindow.fromWebContents(owner);
    if (window) tab.place(window, rect);
    else tab.detach();
  }

  async function launch(session: TabSession, recovery?: GuestRecovery) {
    const { signal } = session.controller;
    signal.throwIfAborted();
    function forward(selection: string, action: "inline" | "theme" | "route-comment") {
      if (
        app.id !== "code-server" ||
        current !== session ||
        (action !== "theme" && (!session.loaded || !session.rect || session.hidden)) ||
        session.owner.isDestroyed()
      )
        return false;
      // The workbench publishes its colors during startup, before it has visible bounds.
      session.owner.send(LAUNCHER_LOCAL_WEB_SELECTION_CHANNEL, {
        id: app.id,
        action,
        selection,
      });
      return true;
    }
    const server = "start" in app ? await app.start(signal, forward) : undefined;
    if (server) session.server = server;
    signal.throwIfAborted();
    const tab =
      "createView" in app
        ? app.createView(signal)
        : server
          ? server.guest
            ? createLocalTab(server.origin, undefined, server.guest)
            : createLocalTab(server.origin)
          : "profile" in app
            ? createDrawDBTab(app.profile)
            : createWorldMonitorTab();
    session.tab = tab;
    const contents = tab.view.webContents;
    function stopped(feedback?: string) {
      if (current !== session) return;
      void close();
      if (session.owner.isDestroyed()) return;
      if (app.id === "plannotator" && feedback !== undefined)
        session.owner.send(LAUNCHER_TAB_STOPPED_CHANNEL, app.id, feedback);
      else session.owner.send(LAUNCHER_TAB_STOPPED_CHANNEL, app.id);
    }
    if (app.id === "plannotator" && server) {
      // The stock success page assumes a connected agent. After the local CLI accepts
      // a decision, show its actual result in the shell instead. Leave failed sends visible.
      contents.session.webRequest.onHeadersReceived((response, resume) => {
        const url = new URL(response.url);
        if (
          current === session &&
          response.method === "POST" &&
          response.statusCode === 200 &&
          url.origin === server.origin &&
          (url.pathname === "/api/feedback" || url.pathname === "/api/exit")
        ) {
          session.hidden = true;
          tab.view.setVisible(false);
        }
        resume({});
      });
    }
    if ("actions" in app && app.actions?.length) {
      // The selection comes from the host, never from the page. The shell shows it and asks first.
      contents.on("context-menu", (_event, params) => {
        const selection = params.selectionText.trim().slice(0, 8_000);
        if (!selection || current !== session || session.owner.isDestroyed()) return;
        Electron.Menu.buildFromTemplate([
          { role: "copy" },
          { type: "separator" },
          ...app.actions!.map((action) => ({
            label: action.label,
            click: () => {
              if (current === session && !session.owner.isDestroyed())
                session.owner.send(LAUNCHER_LOCAL_WEB_SELECTION_CHANNEL, {
                  id: app.id,
                  action: action.id,
                  selection,
                });
            },
          })),
        ]).popup();
      });
    }
    void server?.exited.then((result) => stopped(typeof result === "string" ? result : undefined));
    contents.once("render-process-gone", () => stopped());
    contents.once("destroyed", () => stopped());
    await tab.ready;
    signal.throwIfAborted();
    if (server) {
      // Chromium can stall a startup view transition for four seconds in a zero-size view.
      // Give the detached guest a viewport while it loads. Only layout() may attach it.
      const window = Electron.BrowserWindow.fromWebContents(session.owner);
      if (window) tab.view.setBounds({ ...window.getContentBounds(), x: 0, y: 0 });
      await loadLocalGuest(contents, server.url, { signal, ...(recovery && { recovery }) });
      await server.onLoaded?.(contents);
    } else {
      await contents.loadURL(
        "createView" in app ? app.url : app.id === "drawdb" ? drawDBUrl : worldMonitorUrl,
      );
    }
    signal.throwIfAborted();
    if (app.id === "code-server") {
      session.popup = createGuestWindow(
        app.name,
        () => (current === session ? tab : undefined),
        () => layout(session),
        () => reportWindow(session),
        codeServerWindow,
      );
    }
    session.loaded = true;
    if (session.rect) layout(session);
    return {
      version: server?.version ?? ("createView" in app ? app.version : undefined) ?? "web",
    };
  }

  return {
    async open(owner: Electron.WebContents, recovery?: GuestRecovery) {
      if (owner.isDestroyed()) throw new Error("App window closed.");
      if (current) {
        if (current.owner !== owner) throw new Error("App is open in another window.");
        return current.ready;
      }
      const session: TabSession = {
        owner,
        controller: new AbortController(),
        ready: closing.then(() => launch(session, recovery)),
      };
      current = session;
      owner.once("destroyed", ownerGone);
      owner.once("render-process-gone", ownerGone);
      owner.once("did-navigate", ownerGone);
      try {
        return await session.ready;
      } catch {
        if (current === session) await close();
        throw new Error(
          "name" in app
            ? `Could not start ${app.name}. Try again.`
            : app.id === "hyperframes"
              ? "Could not start HyperFrames. Check your connection and try again."
              : app.id === "plannotator"
                ? "Could not start Plannotator. Check your connection and try again."
                : app.id === "opencode"
                  ? "Could not start OpenCode. Check your connection and try again."
                  : app.id === "drawdb"
                    ? "Could not open drawDB. Check your connection and try again."
                    : "Could not open World Monitor. Check your connection and try again.",
        );
      }
    },
    setSeparate(owner: Electron.WebContents, separate: boolean) {
      if (!current || current.owner !== owner || !current.popup) throw new Error("App is closed.");
      current.placed = true;
      if (separate) current.popup.show();
      else current.popup.dock();
    },
    bounds(owner: Electron.WebContents, rect: Electron.Rectangle | null, separate = false) {
      if (!current || current.owner !== owner) {
        if (rect) throw new Error("App is closed.");
        return;
      }
      if (rect && !current.rect && current.placed && current.popup) reportWindow(current);
      current.preferSeparate = separate;
      current.rect = rect;
      layout(current);
    },
    reviewReply(owner: Electron.WebContents, id: string, answer: string) {
      return current?.owner === owner && current.server?.reviewReply?.(id, answer);
    },
    capture(owner: Electron.WebContents): Electron.WebContents | undefined {
      if (!current || current.owner !== owner || current.hidden) return undefined;
      const window = !owner.isDestroyed() && Electron.BrowserWindow.fromWebContents(owner);
      if (!window || !current.tab?.isVisible(window)) return undefined;
      const contents = current.tab.view.webContents;
      return contents.isDestroyed() ? undefined : contents;
    },
    /** "unknown" unless this tab has a loaded guest whose own server can be asked. */
    async health(): Promise<"up" | "down" | "unknown"> {
      const session = current;
      if (!session?.loaded || !session.server?.health) return "unknown";
      const answer = await session.server.health();
      return current === session ? answer : "unknown";
    },
    close,
    remove() {
      if (!("remove" in app) || !app.remove)
        throw new Error("This website has no runtime to remove.");
      if (current) throw new Error("Close the app before removing it.");
      const removal = closing.then(app.remove);
      closing = removal.catch(() => {});
      return removal;
    },
  };
}
