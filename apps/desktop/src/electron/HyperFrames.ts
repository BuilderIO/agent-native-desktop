// @effect-diagnostics nodeBuiltinImport:off -- Only the managed runtime is removable. The project is user data.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Electron from "electron";
import { LAUNCHER_STUDIO_STOPPED_CHANNEL } from "../ipc/channels.ts";
import { createLocalTab } from "./LocalTab.ts";
import { startStudio } from "./HyperFramesRuntime.ts";

interface StudioSession {
  owner: Electron.WebContents;
  controller: AbortController;
  ready: Promise<{ version: string }>;
  tab?: ReturnType<typeof createLocalTab>;
  server?: Awaited<ReturnType<typeof startStudio>>;
}

export function createHyperFrames(root: string) {
  let current: StudioSession | undefined;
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
    const contents = session.tab?.view.webContents;
    if (contents && !contents.isDestroyed()) contents.close();
    closing = session.ready.catch(() => {}).then(() => session.server?.stop());
    return closing;
  }
  function ownerGone() {
    void close();
  }

  async function launch(session: StudioSession) {
    const { signal } = session.controller;
    signal.throwIfAborted();
    const server = await startStudio(root, signal);
    session.server = server;
    signal.throwIfAborted();
    const tab = createLocalTab(server.origin);
    session.tab = tab;
    const contents = tab.view.webContents;
    function stopped() {
      if (current !== session) return;
      void close();
      if (!session.owner.isDestroyed()) session.owner.send(LAUNCHER_STUDIO_STOPPED_CHANNEL);
    }
    void server.exited.then(stopped);
    contents.once("render-process-gone", stopped);
    contents.once("destroyed", stopped);
    await contents.loadURL(server.url);
    signal.throwIfAborted();
    return { version: server.version };
  }

  return {
    async open(owner: Electron.WebContents) {
      if (owner.isDestroyed()) throw new Error("Studio window closed.");
      if (current) {
        if (current.owner !== owner) throw new Error("Studio is open in another window.");
        return current.ready;
      }
      const session: StudioSession = {
        owner,
        controller: new AbortController(),
        ready: closing.then(() => launch(session)),
      };
      current = session;
      owner.once("destroyed", ownerGone);
      owner.once("render-process-gone", ownerGone);
      owner.once("did-navigate", ownerGone);
      try {
        return await session.ready;
      } catch {
        if (current === session) await close();
        throw new Error("Could not start HyperFrames. Check your connection and try again.");
      }
    },
    bounds(owner: Electron.WebContents, rect: Electron.Rectangle | null) {
      if (!current || current.owner !== owner) {
        if (rect) throw new Error("Studio is closed.");
        return;
      }
      const window = rect && !owner.isDestroyed() && Electron.BrowserWindow.fromWebContents(owner);
      if (window) current.tab?.place(window, rect);
      else current.tab?.detach();
    },
    close,
    remove() {
      if (current) throw new Error("Close HyperFrames before removing it.");
      const removal = closing.then(() =>
        NodeFSP.rm(NodePath.join(root, "runtime"), { recursive: true, force: true }),
      );
      closing = removal.catch(() => {});
      return removal;
    },
  };
}
