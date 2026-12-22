// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Models Electron's real tab, WebContentsView, and BrowserWindow lifecycles without launching a foreground window.
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

interface FakeSession {
  readonly partition: string;
  readonly permissionCheck: ReturnType<typeof vi.fn>;
  readonly permissionRequest: ReturnType<typeof vi.fn>;
  readonly onBeforeRequest: ReturnType<typeof vi.fn>;
  readonly onBeforeSendHeaders: ReturnType<typeof vi.fn>;
  readonly clearCache: ReturnType<typeof vi.fn>;
  readonly clearStorageData: ReturnType<typeof vi.fn>;
  readonly downloadHandlers: Array<(event: { preventDefault(): void }) => void>;
  beforeRequestHandler?: (
    details: { url: string; method: string; resourceType: string },
    callback: (response: { cancel?: boolean }) => void,
  ) => void;
  beforeSendHeadersHandler?: (
    details: { url: string; requestHeaders: Record<string, string> },
    callback: (response: { requestHeaders: Record<string, string> }) => void,
  ) => void;
  permissionCheckHandler?: (
    contents: unknown,
    permission: string,
    requestingOrigin: string,
  ) => boolean;
}

interface FakeWebContents extends NodeEvents.EventEmitter {
  destroyed: boolean;
  currentUrl: string;
  zoomFactor: number;
  devToolsOpened: boolean;
  devToolsTarget?: FakeWebContents | undefined;
  devToolsWebContents: FakeWebContents | null;
  windowOpenHandler?: ((details: { url: string }) => { action: string }) | undefined;
  readonly loadURL: ReturnType<typeof vi.fn>;
  readonly reload: ReturnType<typeof vi.fn>;
  readonly close: ReturnType<typeof vi.fn>;
  readonly setDevToolsWebContents: ReturnType<typeof vi.fn>;
  readonly openDevTools: ReturnType<typeof vi.fn>;
  readonly closeDevTools: ReturnType<typeof vi.fn>;
  readonly isDevToolsOpened: () => boolean;
  readonly isDestroyed: () => boolean;
  readonly getURL: () => string;
  readonly getZoomFactor: () => number;
  readonly setZoomFactor: ReturnType<typeof vi.fn>;
  readonly executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn>;
  readonly setWindowOpenHandler: ReturnType<typeof vi.fn>;
}

interface FakeWebContentsView {
  readonly options: { readonly webPreferences: Record<string, unknown> };
  readonly webContents: FakeWebContents;
  bounds: { x: number; y: number; width: number; height: number };
  readonly setBounds: ReturnType<typeof vi.fn>;
  readonly getBounds: () => { x: number; y: number; width: number; height: number };
}

interface FakeBrowserWindow extends NodeEvents.EventEmitter {
  readonly options: Record<string, unknown>;
  readonly webContents: FakeWebContents;
  destroyed: boolean;
  readonly contentView: {
    readonly children: FakeWebContentsView[];
    readonly addChildView: ReturnType<typeof vi.fn>;
    readonly removeChildView: ReturnType<typeof vi.fn>;
  };
  readonly isDestroyed: () => boolean;
  readonly destroy: ReturnType<typeof vi.fn>;
  readonly getContentBounds: () => { x: number; y: number; width: number; height: number };
}

const mockState = {
  sessions: [] as FakeSession[],
  views: [] as FakeWebContentsView[],
  windows: [] as FakeBrowserWindow[],
  ownerWindow: null as FakeBrowserWindow | null,
  failLoadUrls: new Set<string>(),
};

function makeFakeWebContents(): FakeWebContents {
  const emitter = new NodeEvents.EventEmitter();
  const wc = Object.assign(emitter, {
    destroyed: false,
    currentUrl: "about:blank",
    zoomFactor: 1,
    devToolsOpened: false,
    devToolsTarget: undefined as FakeWebContents | undefined,
    devToolsWebContents: null as FakeWebContents | null,
    windowOpenHandler: undefined as ((details: { url: string }) => { action: string }) | undefined,
    loadURL: vi.fn(async (url: string) => {
      if (mockState.failLoadUrls.has(url)) {
        throw Object.assign(new Error("ERR_CONNECTION_REFUSED"), {
          code: "ERR_CONNECTION_REFUSED",
        });
      }
      wc.currentUrl = url;
    }),
    reload: vi.fn(),
    close: vi.fn(() => {
      if (!wc.destroyed) {
        wc.destroyed = true;
        wc.emit("destroyed");
      }
    }),
    setDevToolsWebContents: vi.fn((dt: FakeWebContents) => {
      wc.devToolsTarget = dt;
      wc.devToolsWebContents = dt;
    }),
    openDevTools: vi.fn(() => {
      wc.devToolsOpened = true;
      if (!wc.devToolsWebContents) {
        wc.devToolsWebContents = makeFakeWebContents();
      }
      wc.emit("devtools-opened");
    }),
    closeDevTools: vi.fn(() => {
      wc.devToolsOpened = false;
      wc.emit("devtools-closed");
    }),
    isDevToolsOpened: () => wc.devToolsOpened,
    isDestroyed: () => wc.destroyed,
    getURL: () => wc.currentUrl,
    getZoomFactor: () => wc.zoomFactor,
    setZoomFactor: vi.fn((z: number) => {
      wc.zoomFactor = z;
    }),
    executeJavaScriptInIsolatedWorld: vi.fn(async () => ({
      width: 1000,
      overflowPx: 0,
      offenders: [],
    })),
    setWindowOpenHandler: vi.fn((fn: (details: { url: string }) => { action: string }) => {
      wc.windowOpenHandler = fn;
    }),
  });
  return wc;
}

function makeFakeSession(partition: string): FakeSession {
  const emitter = new NodeEvents.EventEmitter();
  const sess: FakeSession = {
    partition,
    downloadHandlers: [],
    permissionCheck: vi.fn(
      (handler: (contents: unknown, permission: string, requestingOrigin: string) => boolean) => {
        sess.permissionCheckHandler = handler;
      },
    ),
    permissionRequest: vi.fn(),
    onBeforeRequest: vi.fn((handler) => {
      sess.beforeRequestHandler = handler;
    }),
    onBeforeSendHeaders: vi.fn((handler) => {
      sess.beforeSendHeadersHandler = handler;
    }),
    clearCache: vi.fn(async () => {}),
    clearStorageData: vi.fn(async () => {}),
  };
  const api = Object.assign(emitter, {
    setPermissionCheckHandler: sess.permissionCheck,
    setPermissionRequestHandler: sess.permissionRequest,
    webRequest: {
      onBeforeRequest: sess.onBeforeRequest,
      onBeforeSendHeaders: sess.onBeforeSendHeaders,
    },
    clearCache: sess.clearCache,
    clearStorageData: sess.clearStorageData,
  });
  const origOn = api.on.bind(api);
  api.on = ((event: string, listener: (...args: unknown[]) => void) => {
    if (event === "will-download") {
      sess.downloadHandlers.push(listener as (event: { preventDefault(): void }) => void);
    }
    return origOn(event, listener);
  }) as typeof api.on;
  mockState.sessions.push(sess);
  return api as unknown as FakeSession;
}

function makeFakeBrowserWindow(options: Record<string, unknown> = {}): FakeBrowserWindow {
  const emitter = new NodeEvents.EventEmitter();
  const children: FakeWebContentsView[] = [];
  const wc = makeFakeWebContents();
  const win = Object.assign(emitter, {
    options,
    webContents: wc,
    destroyed: false,
    contentView: {
      children,
      addChildView: vi.fn((view: FakeWebContentsView) => {
        if (!children.includes(view)) children.push(view);
      }),
      removeChildView: vi.fn((view: FakeWebContentsView) => {
        const idx = children.indexOf(view);
        if (idx >= 0) children.splice(idx, 1);
      }),
    },
    isDestroyed: () => win.destroyed,
    destroy: vi.fn(() => {
      if (!win.destroyed) {
        win.destroyed = true;
        wc.destroyed = true;
        win.emit("closed");
      }
    }),
    getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
  });
  return win;
}

vi.mock("electron", () => {
  class MockWebContentsView {
    readonly options: { readonly webPreferences: Record<string, unknown> };
    readonly webContents: FakeWebContents;
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    readonly setBounds = vi.fn((rect: { x: number; y: number; width: number; height: number }) => {
      this.bounds = rect;
    });
    readonly getBounds = () => this.bounds;
    constructor(options: { readonly webPreferences: Record<string, unknown> }) {
      this.options = options;
      this.webContents = makeFakeWebContents();
      mockState.views.push(this as unknown as FakeWebContentsView);
    }
  }

  class MockBrowserWindow {
    static fromWebContents = vi.fn(() => mockState.ownerWindow);
    constructor(options: Record<string, unknown>) {
      const win = makeFakeBrowserWindow(options);
      mockState.windows.push(win);
      return win as unknown as MockBrowserWindow;
    }
  }

  return {
    BrowserWindow: MockBrowserWindow,
    WebContentsView: MockWebContentsView,
    session: {
      fromPartition: vi.fn((partition: string) => makeFakeSession(partition)),
    },
  };
});

import { createDeveloperToolsApps, defaultDeveloperToolsModsRoot } from "./DeveloperToolsApps.ts";
import { DEVELOPER_TOOL_TOKEN_HEADER } from "./DeveloperToolsControllerServer.ts";

const tempDirs: string[] = [];
const httpServers: Array<{ close(): Promise<void> }> = [];

beforeEach(() => {
  mockState.sessions.length = 0;
  mockState.views.length = 0;
  mockState.windows.length = 0;
  mockState.failLoadUrls.clear();
  mockState.ownerWindow = makeFakeBrowserWindow();
});

afterEach(async () => {
  while (httpServers.length > 0) {
    await httpServers
      .pop()!
      .close()
      .catch(() => {});
  }
  while (tempDirs.length > 0) {
    await NodeFSP.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

function makeOwner() {
  return Object.assign(new NodeEvents.EventEmitter(), {
    send: vi.fn(),
    isDestroyed: () => false,
  }) as unknown as Electron.WebContents;
}

function stampHeaders(session: FakeSession, url: string): Record<string, string> {
  let out: Record<string, string> = {};
  session.beforeSendHeadersHandler?.({ url, requestHeaders: {} }, ({ requestHeaders }) => {
    out = requestHeaders;
  });
  return out;
}

async function postController(
  ctrlView: FakeWebContentsView,
  ctrlSession: FakeSession,
  pathname: string,
  body: Record<string, unknown>,
) {
  const origin = new URL(ctrlView.webContents.getURL()).origin;
  const headers = stampHeaders(ctrlSession, `${origin}${pathname}`);
  const res = await fetch(`${origin}${pathname}`, {
    method: "POST",
    headers: {
      ...headers,
      origin,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe("createDeveloperToolsApps", () => {
  it("opens Chrome DevTools in an isolated tab split, attaches Chromium DevTools, and destroys both WebContents on disconnect", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "devtool-apps-"));
    tempDirs.push(root);
    const owner = makeOwner();
    const apps = createDeveloperToolsApps(root, {
      blockedOrigins: ["http://127.0.0.1:4173"],
      modsRoot: defaultDeveloperToolsModsRoot(),
      showWindows: false,
    });
    const tab = apps.tabs.get("chrome-devtools")!;

    await expect(tab.open(owner)).resolves.toEqual({ version: "local" });
    tab.bounds(owner, { x: 0, y: 0, width: 1000, height: 700 });

    const ctrlView = mockState.views[0]!;
    const ctrlSession = mockState.sessions[0]!;
    expect(ctrlView.options.webPreferences.sandbox).toBe(true);
    expect(ctrlView.options.webPreferences.contextIsolation).toBe(true);
    expect(ctrlView.options.webPreferences.nodeIntegration).toBe(false);
    expect(ctrlView.options.webPreferences.webviewTag).toBe(false);
    expect(ctrlView.options.webPreferences.preload).toBeUndefined();
    expect(ctrlSession.partition).not.toContain("persist:");

    // Reject blocked host-shell port across loopback aliases.
    const blocked = await postController(ctrlView, ctrlSession, "/api/connect", {
      url: "http://localhost:4173/",
    });
    expect(blocked.status).toBe(400);
    expect(String(blocked.json.error)).toMatch(/host shell/i);
    expect(mockState.views).toHaveLength(1);

    // Connect to a user-selected local development URL in-tab.
    const connected = await postController(ctrlView, ctrlSession, "/api/connect", {
      url: "http://localhost:5173/app",
      dockMode: "right",
      presentation: "tab",
    });
    expect(connected.status).toBe(200);
    expect(connected.json).toMatchObject({
      connected: true,
      presentation: "tab",
      dockMode: "right",
      activeUrl: "http://localhost:5173/app",
      enabledMods: [],
      viewport: "desktop",
    });

    const targetView = mockState.views[1]!;
    const devtoolsView = mockState.views[2]!;
    const targetSession = mockState.sessions[1]!;
    const devtoolsSession = mockState.sessions[2]!;

    expect(targetSession.partition).not.toContain("persist:");
    expect(devtoolsSession.partition).not.toContain("persist:");
    expect(targetView.options.webPreferences.sandbox).toBe(true);
    expect(targetView.options.webPreferences.nodeIntegration).toBe(false);
    expect(targetView.options.webPreferences.preload).toBeUndefined();
    expect(devtoolsView.options.webPreferences.sandbox).toBe(true);
    expect(devtoolsView.options.webPreferences.preload).toBeUndefined();

    // Real Electron DevTools attached strictly to targetView with activate: false (zero debug port, zero focus steal).
    expect(targetView.webContents.setDevToolsWebContents).toHaveBeenCalledExactlyOnceWith(
      devtoolsView.webContents,
    );
    expect(targetView.webContents.openDevTools).toHaveBeenCalledExactlyOnceWith({
      mode: "detach",
      activate: false,
    });
    expect(targetView.webContents.loadURL).toHaveBeenCalledWith("http://localhost:5173/app");

    // Verify navigation guards block external sites on target and block HTTP on DevTools UI.
    const navExternal = { url: "https://evil.example/", preventDefault: vi.fn() };
    targetView.webContents.emit("will-navigate", navExternal);
    expect(navExternal.preventDefault).toHaveBeenCalledTimes(1);

    const navDevtoolsHttp = { url: "http://localhost:5173/", preventDefault: vi.fn() };
    devtoolsView.webContents.emit("will-navigate", navDevtoolsHttp);
    expect(navDevtoolsHttp.preventDefault).toHaveBeenCalledTimes(1);

    expect(targetView.webContents.windowOpenHandler?.({ url: "https://evil.example" })).toEqual({
      action: "deny",
    });
    expect(devtoolsView.webContents.windowOpenHandler?.({ url: "https://evil.example" })).toEqual({
      action: "deny",
    });

    // Verify bounds split: 40px top bar + 55/45 horizontal split.
    expect(ctrlView.bounds).toEqual({ x: 0, y: 0, width: 1000, height: 40 });
    expect(targetView.bounds).toEqual({ x: 0, y: 40, width: 550, height: 660 });
    expect(devtoolsView.bounds).toEqual({ x: 550, y: 40, width: 450, height: 660 });

    // Viewport switching is rejected while responsive-bar mod is disabled.
    const disabledVp = await postController(ctrlView, ctrlSession, "/api/viewport", {
      viewport: "mobile",
    });
    expect(disabledVp.status).toBe(400);
    expect((await postController(ctrlView, ctrlSession, "/api/viewport-check", {})).status).toBe(
      400,
    );

    // Enable responsive-bar mod and verify reversible viewport constraints.
    const afterEnable = await apps.setMod("chrome-devtools", "responsive-bar", true);
    expect(afterEnable.find((m) => m.id === "responsive-bar")?.enabled).toBe(true);
    const mobileRes = await postController(ctrlView, ctrlSession, "/api/viewport", {
      viewport: "mobile",
    });
    expect(mobileRes.status).toBe(200);
    expect(mobileRes.json.viewport).toBe("mobile");
    expect(targetView.bounds).toEqual({ x: 80, y: 40, width: 390, height: 660 });

    // Layout check measures at each preset's real width and restores the original viewport.
    targetView.webContents.executeJavaScriptInIsolatedWorld.mockImplementation(async () => {
      const width = targetView.bounds.width;
      return width < 500
        ? {
            width,
            overflowPx: 500 - width,
            offenders: [{ selector: "div.wide", overflowPx: 500 - width }],
            checked: true,
          }
        : { width, overflowPx: 0, offenders: [], checked: true };
    });
    const checked = await postController(ctrlView, ctrlSession, "/api/viewport-check", {});
    expect(checked.status).toBe(200);
    expect(
      (checked.json.check as Array<{ viewport: string; width: number; overflowPx: number }>).map(
        (c) => [c.viewport, c.width, c.overflowPx],
      ),
    ).toEqual([
      ["mobile", 390, 110],
      // Tablet is clamped to the 550px DevTools split pane; the check reports the real laid-out width.
      ["tablet", 550, 0],
      ["desktop", 550, 0],
    ]);
    expect(checked.json.viewport).toBe("mobile");
    expect(targetView.bounds).toEqual({ x: 80, y: 40, width: 390, height: 660 });

    // Each measurement is told the width the page must reach, and the script keeps its regex escaped.
    const codes = targetView.webContents.executeJavaScriptInIsolatedWorld.mock.calls
      .slice(-3)
      .map((call) => (call[1] as Array<{ code: string }>)[0]!.code);
    expect(codes.map((code) => /const expected = (\d+);/.exec(code)?.[1])).toEqual([
      "390",
      "550",
      "550",
    ]);
    expect(codes[0]).toContain("split(/\\s+/)");

    // Unreadable content is passed through as not checked, never as a fit.
    targetView.webContents.executeJavaScriptInIsolatedWorld.mockResolvedValue({
      width: 390,
      overflowPx: 0,
      offenders: [],
      checked: false,
      reason: "The main frame is not readable from here",
    });
    const unreadable = await postController(ctrlView, ctrlSession, "/api/viewport-check", {});
    expect(unreadable.status).toBe(200);
    expect(
      (unreadable.json.check as Array<{ checked: boolean; reason?: string }>).every(
        (entry) => !entry.checked && entry.reason,
      ),
    ).toBe(true);
    expect(targetView.bounds).toEqual({ x: 80, y: 40, width: 390, height: 660 });

    // A failed measurement still restores the viewport the user had.
    targetView.webContents.executeJavaScriptInIsolatedWorld.mockRejectedValueOnce(
      new Error("page crashed"),
    );
    const failedCheck = await postController(ctrlView, ctrlSession, "/api/viewport-check", {});
    expect(failedCheck.status).toBe(400);
    expect(targetView.bounds).toEqual({ x: 80, y: 40, width: 390, height: 660 });

    // Undo responsive-bar mod restores stock full-split bounds immediately.
    const afterUndo = await apps.setMod("chrome-devtools", "responsive-bar", false);
    expect(afterUndo.find((m) => m.id === "responsive-bar")?.enabled).toBe(false);
    expect(targetView.bounds).toEqual({ x: 0, y: 40, width: 550, height: 660 });

    // Toggle dock to bottom.
    const docked = await postController(ctrlView, ctrlSession, "/api/dock", { dockMode: "bottom" });
    expect(docked.status).toBe(200);
    expect(targetView.bounds.y).toBe(40);
    expect(devtoolsView.bounds.y).toBeGreaterThan(targetView.bounds.y);

    // Disconnect explicitly destroys BOTH targetView and devtoolsView WebContents and clears ephemeral sessions.
    const disconnected = await postController(ctrlView, ctrlSession, "/api/disconnect", {});
    expect(disconnected.status).toBe(200);
    expect(disconnected.json.connected).toBe(false);
    expect(targetView.webContents.closeDevTools).toHaveBeenCalled();
    expect(targetView.webContents.close).toHaveBeenCalled();
    expect(devtoolsView.webContents.close).toHaveBeenCalled();
    expect(targetSession.clearStorageData).toHaveBeenCalled();
    expect(devtoolsSession.clearStorageData).toHaveBeenCalled();

    await apps.dispose();
  });

  it("opens Chrome DevTools in a fresh isolated unprivileged BrowserWindow without stealing focus", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "devtool-win-"));
    tempDirs.push(root);
    const owner = makeOwner();
    const apps = createDeveloperToolsApps(root, {
      modsRoot: defaultDeveloperToolsModsRoot(),
      showWindows: false,
    });
    const tab = apps.tabs.get("chrome-devtools")!;
    await tab.open(owner);

    const ctrlView = mockState.views[0]!;
    const ctrlSession = mockState.sessions[0]!;

    const res = await postController(ctrlView, ctrlSession, "/api/connect", {
      url: "http://127.0.0.1:3000/",
      dockMode: "bottom",
      presentation: "window",
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      connected: true,
      presentation: "window",
      dockMode: "bottom",
      activeUrl: "http://127.0.0.1:3000/",
    });

    expect(mockState.windows).toHaveLength(1);
    const isolatedWin = mockState.windows[0]!;
    expect(isolatedWin.options.show).toBe(false);
    expect((isolatedWin.options.webPreferences as Record<string, unknown>).sandbox).toBe(true);
    expect((isolatedWin.options.webPreferences as Record<string, unknown>).nodeIntegration).toBe(
      false,
    );
    expect((isolatedWin.options.webPreferences as Record<string, unknown>).preload).toBeUndefined();
    expect(isolatedWin.webContents.openDevTools).toHaveBeenCalledExactlyOnceWith({
      mode: "bottom",
      activate: false,
    });
    // DevTools WebContents inside the standalone window is also guarded strictly to devtools://.
    const dtNav = { url: "https://evil.example/", preventDefault: vi.fn() };
    isolatedWin.webContents.devToolsWebContents!.emit("will-navigate", dtNav);
    expect(dtNav.preventDefault).toHaveBeenCalledTimes(1);

    await apps.dispose();
    expect(isolatedWin.destroy).toHaveBeenCalled();
  });

  it("connects Storybook only to an explicit running local Storybook URL and supports reversible Story Jump & Viewport mods", async () => {
    const sbServer = NodeHttp.createServer((req, res) => {
      if (req.url === "/index.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            v: 5,
            entries: {
              "components-button--primary": {
                id: "components-button--primary",
                title: "Components/Button",
                name: "Primary",
                type: "story",
              },
              "components-card--default": {
                id: "components-card--default",
                title: "Components/Card",
                name: "Default",
                type: "story",
              },
            },
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body><div id='storybook-root'></div></body></html>");
    });
    await new Promise<void>((resolve) => sbServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = sbServer.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind Storybook fixture");
    httpServers.push({
      close: () => new Promise<void>((resolve) => sbServer.close(() => resolve())),
    });
    const sbUrl = `http://127.0.0.1:${addr.port}/`;

    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "devtool-sb-"));
    tempDirs.push(root);
    const owner = makeOwner();
    const apps = createDeveloperToolsApps(root, {
      modsRoot: defaultDeveloperToolsModsRoot(),
      showWindows: false,
    });
    const tab = apps.tabs.get("storybook")!;

    await expect(apps.setMod("storybook", "unknown-mod", true)).rejects.toThrow(/Unknown mod/i);

    await expect(tab.open(owner)).resolves.toEqual({ version: "local" });
    tab.bounds(owner, { x: 0, y: 0, width: 1000, height: 700 });

    const ctrlView = mockState.views[0]!;
    const ctrlSession = mockState.sessions[0]!;

    // Default state is unconnected (zero automatic probes or port scanning).
    const origin = new URL(ctrlView.webContents.getURL()).origin;
    const stateRes = await fetch(`${origin}/api/state`, {
      headers: stampHeaders(ctrlSession, `${origin}/api/state`),
    });
    expect(stateRes.status).toBe(200);
    expect(await stateRes.json()).toMatchObject({
      appId: "storybook",
      connected: false,
      activeUrl: null,
      enabledMods: [],
      viewport: "desktop",
    });

    // Reject non-loopback URL.
    const remoteRes = await postController(ctrlView, ctrlSession, "/api/connect", {
      url: "https://storybook.js.org/",
    });
    expect(remoteRes.status).toBe(400);

    // Connect to the running local Storybook fixture.
    const okRes = await postController(ctrlView, ctrlSession, "/api/connect", {
      url: sbUrl,
    });
    expect(okRes.status).toBe(200);
    expect(okRes.json).toMatchObject({
      connected: true,
      activeUrl: sbUrl,
      storyCount: 2,
      activeStoryId: "components-button--primary",
    });

    const targetView = mockState.views[1]!;
    expect(targetView.webContents.loadURL).toHaveBeenCalledWith(sbUrl);
    expect(tab.capture(owner)).toBe(targetView.webContents);

    // Story jump is rejected until story-jump mod is enabled.
    const blockedJump = await postController(ctrlView, ctrlSession, "/api/story", {
      storyId: "components-card--default",
    });
    expect(blockedJump.status).toBe(400);

    // Enable both Storybook mods, test them, then undo cleanly.
    await apps.setMod("storybook", "story-jump", true);
    await apps.setMod("storybook", "viewport-bar", true);

    const jumped = await postController(ctrlView, ctrlSession, "/api/story", {
      storyId: "components-card--default",
    });
    expect(jumped.status).toBe(200);
    expect(jumped.json.activeStoryId).toBe("components-card--default");
    expect(targetView.webContents.loadURL).toHaveBeenLastCalledWith(
      `http://127.0.0.1:${addr.port}/?path=/story/components-card--default`,
    );

    const tabletRes = await postController(ctrlView, ctrlSession, "/api/viewport", {
      viewport: "tablet",
    });
    expect(tabletRes.status).toBe(200);
    expect(targetView.bounds).toEqual({ x: 116, y: 40, width: 768, height: 660 });

    // Undo both mods and verify persisted state + bounds reset.
    await apps.setMod("storybook", "viewport-bar", false);
    expect(targetView.bounds).toEqual({ x: 0, y: 40, width: 1000, height: 660 });
    await apps.setMod("storybook", "story-jump", false);
    const modsAfterUndo = await apps.mods("storybook");
    expect(modsAfterUndo.every((m) => !m.enabled)).toBe(true);

    // Closing the owner tears down the tab and allows clean removal.
    owner.emit("destroyed");
    await tab.close();
    expect(targetView.webContents.close).toHaveBeenCalled();

    await expect(tab.remove()).resolves.toBeUndefined();
    expect(await NodeFSP.stat(NodePath.join(root, "storybook")).catch(() => null)).toBeNull();
  });

  it("refuses remove() while open and cleans up on failed loadURL without leaking views", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "devtool-err-"));
    tempDirs.push(root);
    const owner = makeOwner();
    const apps = createDeveloperToolsApps(root, {
      modsRoot: defaultDeveloperToolsModsRoot(),
      showWindows: false,
    });
    const tab = apps.tabs.get("chrome-devtools")!;
    await tab.open(owner);

    await expect(tab.remove()).rejects.toThrow(/Close the app before removing/i);

    const ctrlView = mockState.views[0]!;
    const ctrlSession = mockState.sessions[0]!;
    mockState.failLoadUrls.add("http://localhost:9999/");

    const failed = await postController(ctrlView, ctrlSession, "/api/connect", {
      url: "http://localhost:9999/",
      presentation: "tab",
    });
    expect(failed.status).toBe(502);
    expect(String(failed.json.error)).toMatch(/Could not reach/i);
    // Both failed targetView and devtoolsView were cleanly closed.
    expect(mockState.views[1]!.webContents.close).toHaveBeenCalled();
    expect(mockState.views[2]!.webContents.close).toHaveBeenCalled();

    // Token header is never leaked to other origins.
    const leaked = stampHeaders(ctrlSession, "http://localhost:9999/");
    expect(leaked[DEVELOPER_TOOL_TOKEN_HEADER]).toBeUndefined();

    await apps.dispose();
  });
});
