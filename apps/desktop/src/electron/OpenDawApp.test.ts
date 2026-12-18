// @effect-diagnostics nodeBuiltinImport:off -- Exercise AppTab ownership and protocol teardown with Electron event doubles.
import * as NodeEvents from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { createOpenDaw } from "./OpenDawApp.ts";
import { openDawOrigin } from "./OpenDawSource.ts";
import { verifyOpenDaw } from "./OpenDawVerify.ts";

const fromPath = vi.hoisted(() => vi.fn());
const loadURL = vi.hoisted(() => vi.fn());
const executeJavaScriptInIsolatedWorld = vi.hoisted(() => vi.fn(async () => true));
const destroyWindow = vi.hoisted(() => vi.fn());
const windows = new WeakMap<object, unknown>();
vi.mock("electron", () => ({
  session: { fromPath },
  BrowserWindow: class {
    webContents = Object.assign(new NodeEvents.EventEmitter(), {
      isDestroyed: () => false,
      getZoomFactor: () => 1,
    });
    contentView = {
      children: [] as unknown[],
      addChildView: vi.fn((view: unknown) => {
        this.contentView.children.push(view);
      }),
      removeChildView: vi.fn((view: unknown) => {
        const index = this.contentView.children.indexOf(view);
        if (index >= 0) this.contentView.children.splice(index, 1);
      }),
    };
    isDestroyed = () => false;
    getContentBounds = () => ({ x: 0, y: 0, width: 1280, height: 800 });
    destroy = destroyWindow;
    constructor() {
      windows.set(this.webContents, this);
    }
    static fromWebContents(contents: object) {
      return windows.get(contents) ?? null;
    }
  },
  WebContentsView: class {
    #bounds = { x: 0, y: 0, width: 0, height: 0 };
    setBounds = vi.fn((rect: { x: number; y: number; width: number; height: number }) => {
      this.#bounds = rect;
    });
    getBounds = () => this.#bounds;
    webContents = Object.assign(new NodeEvents.EventEmitter(), {
      loadURL,
      getURL: () => openDawOrigin + "/",
      getZoomFactor: () => 1,
      setZoomFactor: vi.fn(),
      executeJavaScriptInIsolatedWorld,
      isDestroyed: () => false,
      setWindowOpenHandler: vi.fn(),
      close: vi.fn(),
    });
  },
}));

function fixture() {
  const session = Object.assign(new NodeEvents.EventEmitter(), {
    clearCache: vi.fn(async () => {}),
    clearStorageData: vi.fn(async () => {}),
    protocol: { handle: vi.fn(), unhandle: vi.fn() },
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn() },
  });
  fromPath.mockReset().mockReturnValue(session);
  loadURL.mockReset();
  const owner = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
  }) as unknown as Electron.WebContents;
  const activeDist = vi.fn(async () => ({
    dir: "/edition",
    id: "edition-1",
    preview: false,
    verifyAsset: () => true,
  }));
  return { session, owner, activeDist };
}

it("loads the selected edition in the same private profile on reopen and denies capture requests", async () => {
  const { session, owner, activeDist } = fixture();
  const root = "/profile/opendaw";
  const tab = createOpenDaw({ root, activeDist });
  await tab.open(owner);
  expect(fromPath).toHaveBeenCalledExactlyOnceWith(root);
  expect(session.clearStorageData).toHaveBeenCalledExactlyOnceWith({
    storages: ["serviceworkers", "cachestorage"],
  });
  expect(session.protocol.handle).toHaveBeenCalledWith("https", expect.any(Function));
  expect(loadURL).toHaveBeenCalledExactlyOnceWith(openDawOrigin + "/");
  const check = session.setPermissionCheckHandler.mock.calls[0]![0];
  const request = session.setPermissionRequestHandler.mock.calls[0]![0];
  expect(check(null, "media")).toBe(false);
  const answer = vi.fn();
  request(null, "media", answer);
  expect(answer).toHaveBeenCalledWith(false);
  await tab.close();
  expect(session.protocol.unhandle).toHaveBeenCalledExactlyOnceWith("https");
  await tab.open(owner);
  expect(activeDist).toHaveBeenCalledTimes(2);
  expect(session.listenerCount("will-download")).toBe(1);
  owner.emit("destroyed");
  await tab.close();
  expect(session.protocol.unhandle).toHaveBeenCalledTimes(2);
});

it("does not navigate to an edition that lacks per-file verification", async () => {
  const { session, owner } = fixture();
  const tab = createOpenDaw({
    root: "/profile/opendaw",
    activeDist: async () => ({ id: "edition-1", dir: "/edition", preview: false }),
  });
  await expect(tab.open(owner)).rejects.toThrow("Could not start openDAW");
  expect(session.protocol.handle).not.toHaveBeenCalled();
  expect(loadURL).not.toHaveBeenCalled();
  expect(owner.listenerCount("destroyed")).toBe(0);
});

it("runs the two-session persistence and 48 kHz AudioWorklet verifier in a disposable profile", async () => {
  fixture();
  executeJavaScriptInIsolatedWorld.mockReset().mockResolvedValue(true);
  destroyWindow.mockReset();
  const result = await verifyOpenDaw({
    dir: "/edition",
    id: "edition-1",
    preview: false,
    verifyAsset: () => true,
  });
  expect(result).toEqual({ isolated: true, storagePersisted: true, workletSampleRate: 48_000 });
  expect(executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(3);
  expect(destroyWindow).toHaveBeenCalledTimes(1);
});
