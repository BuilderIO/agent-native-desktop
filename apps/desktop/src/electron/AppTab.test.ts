import * as NodeEvents from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { createAppTab } from "./AppTab.ts";
import { createLocalTab } from "./LocalTab.ts";

const windows = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");
  class Window extends EventEmitter {
    static fromWebContents = () => ({
      getContentBounds: () => ({ x: 30, y: 80, width: 1200, height: 800 }),
    });
    readonly options: Electron.BrowserWindowConstructorOptions;
    constructor(options: Electron.BrowserWindowConstructorOptions) {
      super();
      this.options = options;
      opened.push(this);
    }
    isDestroyed = () => false;
    isFullScreen = vi.fn(() => false);
    isMinimized = () => false;
    focus = vi.fn();
    show = vi.fn();
    close = () => this.destroy();
    destroy = () => this.emit("closed");
  }
  const opened: Window[] = [];
  return { Window, opened };
});

vi.mock("electron", () => ({ BrowserWindow: windows.Window }));
vi.mock("./LocalTab.ts", () => ({
  webPreferences: { sandbox: true },
  createLocalTab: vi.fn(),
  createWorldMonitorTab: vi.fn(),
  worldMonitorUrl: "https://www.worldmonitor.app/dashboard",
}));

const origin = "http://127.0.0.1:34567";

function fixture(guest?: { storage: string; headers: Record<string, string> }) {
  const exit = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const server = {
    origin,
    url: origin + "/",
    version: "test",
    ...(guest ? { guest } : {}),
    exited: exit.promise,
    stop: vi.fn(async () => exit.resolve()),
  };
  const contents = Object.assign(new NodeEvents.EventEmitter(), {
    loadURL: vi.fn<Electron.WebContents["loadURL"]>(async () => {}),
    getURL: () => origin + "/",
    executeJavaScriptInIsolatedWorld: vi.fn(async () => true),
    isDestroyed: () => false,
    close: vi.fn(),
    focus: vi.fn(),
    insertCSS: vi.fn(async (_css: string) => "workbench"),
    removeInsertedCSS: vi.fn(async (_key: string) => {}),
    setIgnoreMenuShortcuts: vi.fn(),
  });
  const tab = {
    view: { webContents: contents, setBounds: vi.fn() },
    focused: () => true,
    detach: vi.fn(),
    place: vi.fn(),
    ready: ready.promise,
  };
  vi.mocked(createLocalTab)
    .mockReset()
    .mockReturnValue(tab as unknown as ReturnType<typeof createLocalTab>);
  const owner = Object.assign(new NodeEvents.EventEmitter(), {
    send: vi.fn(),
    isDestroyed: () => false,
  }) as unknown as Electron.WebContents;
  const start = vi.fn(async () => server);
  const app = createAppTab({
    id: "opencode",
    start,
    remove: async () => {},
  });
  return { app, owner, contents, ready, server, start, tab };
}

it("opens a guest with its storage and token, and loads it only after the session is ready", async () => {
  const guest = { storage: "/profile/web", headers: { "x-launch": "token" } };
  const { app, owner, contents, ready } = fixture(guest);
  const opening = app.open(owner);
  await vi.waitFor(() => expect(createLocalTab).toHaveBeenCalled());
  expect(createLocalTab).toHaveBeenCalledExactlyOnceWith(origin, undefined, guest);
  await Promise.resolve();
  expect(contents.loadURL).not.toHaveBeenCalled();
  ready.resolve();
  await opening;
  expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith(origin + "/");
  await app.close();
});

it("opens a server without a guest as before", async () => {
  const { app, owner, ready } = fixture();
  ready.resolve();
  await app.open(owner);
  expect(createLocalTab).toHaveBeenCalledExactlyOnceWith(origin);
  await app.close();
});

it("retries an empty local shell once in the same session before reporting Open", async () => {
  const { app, owner, contents, ready, server } = fixture();
  contents.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce(false);
  ready.resolve();
  const opened = await Promise.all([app.open(owner), app.open(owner)]);
  expect(opened).toEqual([{ version: "test" }, { version: "test" }]);
  expect(createLocalTab).toHaveBeenCalledTimes(1);
  expect(contents.loadURL).toHaveBeenCalledTimes(2);
  expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2);
  expect(server.stop).not.toHaveBeenCalled();
  await app.close();
});

it("stops a persistently empty app and allows a fresh manual Retry", async () => {
  const { app, owner, contents, ready, server, start } = fixture();
  contents.executeJavaScriptInIsolatedWorld.mockResolvedValue(false);
  ready.resolve();
  await expect(app.open(owner)).rejects.toThrow("Could not start OpenCode");
  expect(contents.loadURL).toHaveBeenCalledTimes(2);
  expect(server.stop).toHaveBeenCalledTimes(1);
  const next = fixture();
  start.mockResolvedValueOnce(next.server);
  next.ready.resolve();
  await expect(app.open(owner)).resolves.toEqual({ version: "test" });
  expect(next.contents.loadURL).toHaveBeenCalledTimes(1);
  await app.close();
});

it.each(["allowed", "denied", "revoked", "invalid", "still-empty"] as const)(
  "allows only one host-validated recovery proposal for a persistent empty shell (%s)",
  async (scenario) => {
    const { app, owner, contents, ready, server } = fixture();
    const authorized = vi.fn(() => scenario !== "denied");
    const propose = vi.fn(async () => {
      if (scenario === "revoked") authorized.mockReturnValue(false);
      return scenario === "invalid" ? { url: "https://example.invalid" } : "revalidate-entry";
    });
    contents.executeJavaScriptInIsolatedWorld
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValue(scenario !== "still-empty");
    ready.resolve();
    const result = app.open(owner, { authorized, propose });
    if (scenario === "allowed") {
      await expect(result).resolves.toEqual({ version: "test" });
      expect(server.stop).not.toHaveBeenCalled();
      expect(contents.loadURL).toHaveBeenLastCalledWith(origin + "/", {
        extraHeaders: "Cache-Control: no-cache\n",
      });
    } else {
      await expect(result).rejects.toThrow("Could not start OpenCode");
      expect(server.stop).toHaveBeenCalledTimes(1);
    }
    expect(propose).toHaveBeenCalledTimes(scenario === "denied" ? 0 : 1);
    expect(contents.loadURL).toHaveBeenCalledTimes(
      scenario === "allowed" || scenario === "still-empty" ? 3 : 2,
    );
    await app.close();
  },
);

it("revokes a pending proposal on owner loss and ignores a late response", async () => {
  const { app, owner, contents, ready, server } = fixture();
  const started = Promise.withResolvers<AbortSignal>();
  const answer = Promise.withResolvers<string>();
  contents.executeJavaScriptInIsolatedWorld.mockResolvedValue(false);
  ready.resolve();
  const opening = app.open(owner, {
    authorized: () => true,
    propose: (_reason, signal) => {
      started.resolve(signal);
      return answer.promise;
    },
  });
  const signal = await started.promise;
  owner.emit("destroyed");
  await expect(opening).rejects.toThrow("Could not start OpenCode");
  expect(signal.aborted).toBe(true);
  answer.resolve("revalidate-entry");
  await app.close();
  expect(contents.loadURL).toHaveBeenCalledTimes(2);
  expect(server.stop).toHaveBeenCalledTimes(1);
});

it("never retries a cancelled navigation or asks a provider to override it", async () => {
  const { app, owner, contents, ready } = fixture();
  contents.loadURL.mockRejectedValueOnce(
    Object.assign(new Error("aborted"), { code: "ERR_ABORTED" }),
  );
  const propose = vi.fn();
  ready.resolve();
  await expect(app.open(owner, { authorized: () => true, propose })).rejects.toThrow(
    "Could not start OpenCode",
  );
  expect(contents.loadURL).toHaveBeenCalledTimes(1);
  expect(propose).not.toHaveBeenCalled();
});

it("sizes the detached guest before navigation and places it at the latest bounds only after mount", async () => {
  const { app, owner, contents, ready, tab } = fixture();
  const bounds = { x: 1, y: 2, width: 400, height: 300 };
  const checking = Promise.withResolvers<void>();
  const mounted = Promise.withResolvers<boolean>();
  contents.executeJavaScriptInIsolatedWorld.mockImplementationOnce(() => {
    checking.resolve();
    return mounted.promise;
  });
  ready.resolve();
  const result = app.open(owner);
  await checking.promise;
  expect(tab.view.setBounds).toHaveBeenCalledWith({ x: 0, y: 0, width: 1200, height: 800 });
  expect(tab.view.setBounds).toHaveBeenCalledBefore(contents.loadURL);
  app.bounds(owner, bounds);
  app.bounds(owner, null);
  app.bounds(owner, { ...bounds, x: 10 });
  expect(tab.place).not.toHaveBeenCalled();
  mounted.resolve(true);
  await result;
  expect(tab.place).toHaveBeenCalledExactlyOnceWith(expect.anything(), { ...bounds, x: 10 });
  await app.close();
});

it("rejects a changed origin before inspecting or reloading its document", async () => {
  const { app, owner, contents, ready } = fixture();
  contents.getURL = () => "http://127.0.0.1:34568/";
  const propose = vi.fn();
  ready.resolve();
  await expect(app.open(owner, { authorized: () => true, propose })).rejects.toThrow(
    "Could not start OpenCode",
  );
  expect(contents.loadURL).toHaveBeenCalledTimes(1);
  expect(contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  expect(propose).not.toHaveBeenCalled();
});

it("only forwards code drafts from the visible, loaded tab to its current owner", async () => {
  const { owner, server, ready } = fixture();
  const reviewReply = vi.fn(() => true);
  let draft:
    | ((selection: string, action: "inline" | "theme" | "route-comment") => boolean)
    | undefined;
  const app = createAppTab({
    id: "code-server",
    name: "VS Code (OSS)",
    start: async (_signal, forward) => {
      draft = forward;
      return { ...server, reviewReply };
    },
    remove: async () => {},
  });
  ready.resolve();
  await app.open(owner);
  expect(draft?.("hidden", "route-comment")).toBe(false);
  expect(draft?.("hidden", "inline")).toBe(false);
  app.bounds(owner, { x: 0, y: 0, width: 900, height: 600 });
  expect(draft?.("visible", "inline")).toBe(true);
  expect(owner.send).toHaveBeenCalledExactlyOnceWith("desktop:launcher-local-web-selection", {
    id: "code-server",
    action: "inline",
    selection: "visible",
  });
  expect(draft?.("note", "route-comment")).toBe(true);
  expect(app.reviewReply(fixture().owner, "id", "wrong owner")).toBeFalsy();
  expect(app.reviewReply(owner, "id", "proposal")).toBe(true);
  expect(draft?.("colors", "theme")).toBe(true);
  expect(owner.send).toHaveBeenLastCalledWith("desktop:launcher-local-web-selection", {
    id: "code-server",
    action: "theme",
    selection: "colors",
  });
  await app.close();
  expect(draft?.("colors", "theme")).toBe(false);
  expect(app.reviewReply(owner, "id", "stale")).toBeFalsy();
  expect(reviewReply).toHaveBeenCalledExactlyOnceWith("id", "proposal");
  expect(draft?.("stale", "inline")).toBe(false);
});

it("moves one editor between the pane and the Mac window without restarting it", async () => {
  const { start, owner, contents, tab, ready, server } = fixture();
  const app = createAppTab({
    id: "code-server",
    name: "VS Code (OSS)",
    start,
    remove: async () => {},
  });
  const rect = { x: 10, y: 60, width: 750, height: 500 };
  ready.resolve();
  await app.open(owner);
  app.bounds(owner, rect);
  expect(tab.place).toHaveBeenLastCalledWith(expect.anything(), rect);
  expect(() => app.setSeparate(fixture().owner, true)).toThrow();
  const before = windows.opened.length;
  app.setSeparate(owner, true);
  const popup = windows.opened.at(-1)!;
  expect(popup.options).toMatchObject({
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 12, y: 10 },
    webPreferences: { sandbox: true },
  });
  expect(tab.place).toHaveBeenLastCalledWith(popup, null);
  expect(owner.send).toHaveBeenLastCalledWith("desktop:launcher-t3-window", true, "code-server");
  app.bounds(owner, null);
  app.setSeparate(owner, true);
  await app.open(owner);
  expect(windows.opened.length).toBe(before + 1);
  expect(contents.insertCSS.mock.calls.at(-1)?.[0]).toContain("padding-left: 84px");
  popup.isFullScreen.mockReturnValue(true);
  popup.emit("enter-full-screen");
  expect(contents.insertCSS.mock.calls.at(-1)?.[0]).toContain("padding-left: 0px");
  popup.isFullScreen.mockReturnValue(false);
  popup.emit("leave-full-screen");
  contents.emit("dom-ready");
  expect(contents.insertCSS.mock.calls.at(-1)?.[0]).toContain("padding-left: 84px");
  for (const code of ["KeyW", "KeyP", "KeyQ"]) {
    contents.emit("before-input-event", {}, { type: "keyDown", code, meta: true });
    expect(contents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(code !== "KeyQ");
  }
  await Promise.resolve();
  popup.close();
  expect(contents.listenerCount("before-input-event")).toBe(0);
  expect(contents.listenerCount("dom-ready")).toBe(0);
  expect(contents.removeInsertedCSS).toHaveBeenCalledWith("workbench");
  expect(owner.send).toHaveBeenLastCalledWith("desktop:launcher-t3-window", false, "code-server");
  app.bounds(owner, rect, true);
  expect(tab.place).toHaveBeenLastCalledWith(expect.anything(), rect);
  expect(start).toHaveBeenCalledTimes(1);
  expect(contents.loadURL).toHaveBeenCalledTimes(1);
  expect(server.stop).not.toHaveBeenCalled();
  await app.close();
  expect(server.stop).toHaveBeenCalledTimes(1);
});

it("restores a preferred editor window only at the first visible placement", async () => {
  const { start, owner, tab, ready, contents } = fixture();
  const app = createAppTab({ id: "code-server", name: "Editor", start, remove: async () => {} });
  const rect = { x: 0, y: 0, width: 600, height: 400 };
  ready.resolve();
  const before = windows.opened.length;
  await app.open(owner);
  app.bounds(owner, null);
  expect(windows.opened.length).toBe(before);
  app.bounds(owner, rect, true);
  expect(windows.opened.length).toBe(before + 1);
  app.setSeparate(owner, false);
  app.bounds(owner, rect, true);
  expect(tab.place).toHaveBeenLastCalledWith(expect.anything(), rect);
  expect(windows.opened.length).toBe(before + 1);
  app.setSeparate(owner, true);
  await app.close();
  expect(contents.listenerCount("before-input-event")).toBe(0);
  expect(contents.close).toHaveBeenCalledTimes(1);
});
