// oxlint-disable effecttsgo/node-builtin-import -- Disposable built guest for activation checks.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Electron from "electron";
import { expect, it, vi } from "vite-plus/test";
import { createT3View } from "./T3View.ts";
import { hostAppearance } from "./T3Appearance.ts";

const mocks = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");
  const report = vi.fn();
  const background = vi.fn(() => true);
  const entry = vi.fn();
  const navigate = vi.fn();
  const mounted = vi.fn();
  class Window {
    static fromWebContents = () => owner;
    static popup: Window;
    contentView = {
      children: new Set<View>(),
      addChildView: (view: View) => this.contentView.children.add(view),
      removeChildView: (view: View) => this.contentView.children.delete(view),
    };
    webContents = {
      on: vi.fn(),
      getZoomFactor: () => 1.25,
      isDestroyed: () => false,
      send: (channel: string, ...args: unknown[]) => report(channel, ...args),
    };
    getContentBounds = () => ({ x: 50, y: 80, width: 900, height: 650 });
    isDestroyed = () => false;
    isFocused = () => true;
    isMinimized = vi.fn(() => false);
    restore = vi.fn();
    show = vi.fn();
    focus = vi.fn();
    on = vi.fn<(event: "resize", listener: () => void) => void>();
    once(_event: "closed", close: () => void) {
      this.destroy = close;
    }
    destroy = () => {};
    close = () => this.destroy();
    constructor() {
      Window.popup = this;
    }
  }
  const owner = new Window();
  const fetch = vi.fn<typeof globalThis.fetch>();
  class View {
    url = "";
    bounds?: Electron.Rectangle;
    setBounds(rect: Electron.Rectangle) {
      this.bounds = rect;
    }
    getBounds(): Electron.Rectangle {
      return this.bounds ?? { x: 0, y: 0, width: 0, height: 0 };
    }
    private readonly events = new EventEmitter();
    webContents = Object.assign(this.events, {
      send: vi.fn(),
      setWindowOpenHandler: vi.fn<Electron.WebContents["setWindowOpenHandler"]>(),
      session: {
        fetch,
        clearStorageData: vi.fn(async () => {}),
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
      },
      getZoomFactor: () => 1.25,
      loadURL: vi.fn(async (target: string) => {
        this.url = target;
        await navigate();
      }),
      getURL: () => this.url,
      executeJavaScriptInIsolatedWorld: (_world: number, scripts: { code: string }[]) =>
        scripts[0]?.code.includes("script[type=") ? entry() : mounted(),
      reload: vi.fn(),
      focus: vi.fn(),
      close: vi.fn((): void => {
        this.events.emit("destroyed");
      }),
      isDestroyed: () => false,
    });
  }
  const electron = {
    BrowserWindow: Window,
    WebContentsView: View,
    ipcMain: {
      handle: vi.fn(),
      removeHandler: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    },
    session: {
      fromPath: vi.fn((_path: string) => ({
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        on: vi.fn(),
        off: vi.fn(),
        clearCache: vi.fn(async () => {}),
        webRequest: { onBeforeRequest: vi.fn(), onBeforeSendHeaders: vi.fn() },
      })),
      fromPartition: () => ({
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        on: vi.fn(),
        webRequest: { onBeforeRequest: vi.fn() },
      }),
    },
    shell: { openExternal: vi.fn(async () => {}) },
  };
  return { electron, owner, fetch, report, entry, navigate, mounted, background };
});

vi.mock("electron", () => mocks.electron);
vi.mock("./ElectronWindow.ts", () => ({
  isBackgroundProof: mocks.background,
  registerAuxiliaryWindow: vi.fn(),
}));

const url = "http://127.0.0.1:4000/pair#token=fixture";
const owner = mocks.owner.webContents as unknown as Electron.WebContents;
const rect = { x: 40, y: 80, width: 520, height: 400 };
const popup = () => mocks.electron.BrowserWindow.popup;

function setup() {
  mocks.report.mockClear();
  mocks.background.mockReturnValue(true);
  mocks.navigate.mockReset();
  mocks.mounted.mockReset().mockResolvedValue(true);
  mocks.entry.mockReset();
  mocks.fetch.mockReset().mockImplementation(async () => Response.json({ authenticated: true }));
  const t3 = createT3View({ bind: async () => {} }, "/fixture/t3-host/electron");
  return { ...t3, [Symbol.dispose]: t3.dispose };
}

it("allows attachment previews only from the current T3 origin in the saved profile", async () => {
  using t3 = setup();
  await t3.load(url);
  const session = mocks.electron.session.fromPath.mock.results.at(-1)!;
  if (session.type !== "return") throw new Error("Missing saved profile");
  const guard = session.value.webRequest.onBeforeRequest.mock.calls.at(-1)![0] as (
    request: { url: string; method: string; resourceType: string },
    answer: (response: { cancel: boolean }) => void,
  ) => void;
  for (const [port, cancel] of [
    [4000, false],
    [4001, true],
  ] as const) {
    const answer = vi.fn();
    guard(
      { url: `blob:http://127.0.0.1:${port}/attachment`, method: "GET", resourceType: "image" },
      answer,
    );
    expect(answer).toHaveBeenCalledWith({ cancel });
  }
});

it("keeps the T3 browser profile across edition changes and resets only transient authentication", async () => {
  mocks.electron.session.fromPath.mockClear();
  using t3 = setup();
  t3.bounds(owner, rect);
  await t3.load(url);
  await t3.load(url.replace("fixture", "next"));
  expect(mocks.electron.session.fromPath.mock.calls).toEqual([
    ["/fixture/t3-host/electron"],
    ["/fixture/t3-host/electron"],
  ]);
  const [view] = mocks.owner.contentView.children;
  await t3.load(url.replace("fixture", "preview"), undefined, { preview: true });
  expect(mocks.electron.session.fromPath).toHaveBeenCalledTimes(2);
  expect(view!.webContents.session.clearStorageData).toHaveBeenCalledWith({
    storages: ["cookies", "serviceworkers", "cachestorage"],
  });
});

it("rejects a stale document after a successful navigation and accepts the matching entry on retry", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "guest-entry-"),
  );
  await NodeFSP.writeFile(
    NodePath.join(root.path, "index.html"),
    '<script type="module" crossorigin src="/assets/index-picker.js"></script>',
  );
  using t3 = setup();
  t3.bounds(owner, rect);
  mocks.entry
    .mockResolvedValueOnce("/assets/index-stock.js")
    .mockResolvedValueOnce("/assets/index-stock.js")
    .mockResolvedValueOnce("/assets/index-picker.js");
  await expect(t3.load(url, root.path)).rejects.toThrow("Unable to open local T3");
  expect(mocks.owner.contentView.children.size).toBe(0);
  await t3.load(url, root.path);
  expect(mocks.owner.contentView.children.size).toBe(1);
});

it("brings the same standalone guest back from the launcher after switching tabs", async () => {
  using t3 = setup();
  await t3.load(url);
  t3.popOut();
  const [view] = popup().contentView.children;
  const { report } = mocks;
  t3.bounds(owner, rect, "dark");
  expect(report).toHaveBeenLastCalledWith("desktop:launcher-t3-window", true);
  t3.bounds(owner, null);
  t3.bounds(owner, rect, "light");
  expect(report).toHaveBeenCalledTimes(2);
  const window = popup();
  t3.popOut();
  expect(popup()).toBe(window);
  t3.dock();
  t3.dock();
  expect(report).toHaveBeenLastCalledWith("desktop:launcher-t3-window", false);
  expect([...mocks.owner.contentView.children]).toEqual([view]);
  expect(view?.webContents.send).toHaveBeenLastCalledWith(hostAppearance, "light");
  expect(view?.webContents.loadURL).toHaveBeenCalledTimes(1);
  expect(view?.webContents.close).not.toHaveBeenCalled();
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  t3.popOut();
  expect(report).toHaveBeenLastCalledWith("desktop:launcher-t3-window", true);
  popup().close();
  expect(report).toHaveBeenLastCalledWith("desktop:launcher-t3-window", false);
});

it("resizes and refocuses the same T3 guest before handing keyboard focus back to its tab", async () => {
  using t3 = setup();
  mocks.background.mockReturnValue(false);
  await t3.load(url);
  t3.bounds(owner, rect);
  t3.popOut();
  const window = popup();
  const [view] = window.contentView.children;
  const focus = view!.webContents.focus;
  expect(focus).toHaveBeenCalledOnce();
  window.getContentBounds = () => ({ x: 24, y: 40, width: 820, height: 710 });
  window.on.mock.calls.find(([event]) => event === "resize")![1]();
  expect(view!.bounds).toEqual({ x: 0, y: 0, width: 820, height: 710 });
  expect(focus).toHaveBeenCalledOnce();
  window.isMinimized.mockReturnValue(true);
  t3.popOut();
  expect(window.restore).toHaveBeenCalledOnce();
  expect(focus).toHaveBeenCalledTimes(2);
  t3.dock();
  expect([...mocks.owner.contentView.children]).toEqual([view]);
  expect(focus).toHaveBeenCalledTimes(3);
  expect(view!.webContents.loadURL).toHaveBeenCalledOnce();
});

it("recovers the paired T3 renderer once without looping or pairing again", async () => {
  using t3 = setup();
  await t3.load(url);
  t3.bounds(owner, rect, "dark");
  const [view] = mocks.owner.contentView.children;
  const contents = view!.webContents;
  contents.emit("render-process-gone", {}, { reason: "killed" });
  expect(contents.reload).toHaveBeenCalledTimes(1);
  contents.emit("did-finish-load");
  expect(contents.send).toHaveBeenLastCalledWith(hostAppearance, "dark");
  t3.popOut();
  expect([...popup().contentView.children]).toEqual([view]);
  contents.emit("render-process-gone", {}, { reason: "crashed" });
  expect(contents.reload).toHaveBeenCalledTimes(1);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

it("scopes the appearance override to the docked guest and uses the latest theme on return", async () => {
  using t3 = setup();
  await t3.load(url);
  t3.bounds(owner, rect, "dark");
  const [view] = mocks.owner.contentView.children;
  const send = view!.webContents.send;
  expect(send).toHaveBeenLastCalledWith(hostAppearance, "dark");
  t3.bounds(owner, rect, "dark");
  t3.bounds(owner, null);
  t3.bounds(owner, rect, "dark");
  expect(send).toHaveBeenCalledTimes(1);
  t3.popOut();
  expect(send).toHaveBeenLastCalledWith(hostAppearance, null);
  t3.bounds(owner, rect, "light");
  expect(send).toHaveBeenCalledTimes(2);
  popup().destroy();
  expect(send).toHaveBeenLastCalledWith(hostAppearance, "light");
  t3.bounds(owner, rect, null);
  expect(send).toHaveBeenLastCalledWith(hostAppearance, null);
  expect([...mocks.owner.contentView.children]).toEqual([view]);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

it("keeps one live guest across standalone activation, zoomed embedding and modal changes", async () => {
  using t3 = setup();
  await Promise.all([t3.load(url), t3.load(url)]);
  t3.popOut();
  const [view] = popup().contentView.children;
  expect(view?.bounds).toEqual({ x: 0, y: 0, width: 900, height: 650 });
  t3.bounds(owner, rect);
  expect(mocks.owner.contentView.children.size).toBe(0);
  popup().destroy();
  expect([...mocks.owner.contentView.children]).toEqual([view]);
  expect(view?.bounds).toEqual({ x: 50, y: 100, width: 650, height: 500 });
  t3.bounds(owner, null);
  expect(mocks.owner.contentView.children.size).toBe(0);
  t3.bounds(owner, rect);
  t3.popOut();
  t3.bounds(owner, null);
  popup().destroy();
  expect(mocks.owner.contentView.children.size).toBe(0);
  await t3.load(url);
  t3.bounds(owner, rect);
  expect([...mocks.owner.contentView.children]).toEqual([view]);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  expect(view?.webContents.loadURL.mock.calls).toEqual([["http://127.0.0.1:4000"]]);
});

it("lets the previous T3 document finish its draft write before binding the next edition", async () => {
  const bind = vi.fn(async () => {});
  const t3 = createT3View({ bind }, "/fixture/t3-host/electron");
  t3.bounds(owner, rect);
  await t3.load(url);
  const [old] = mocks.owner.contentView.children;
  old!.webContents.close.mockImplementationOnce(() => {});
  const next = t3.load(url.replace("4000", "4001"));
  const boundBeforeClose = bind.mock.calls.length;
  old!.webContents.emit("destroyed");
  await next;
  await t3.dispose();
  expect(old!.webContents.close).toHaveBeenCalledWith({ waitForBeforeUnload: true });
  expect(boundBeforeClose).toBe(1);
  expect(bind).toHaveBeenCalledTimes(2);
});

it("keeps the new guest when an older pairing fails and hides credentials in failures", async () => {
  using t3 = setup();
  const pending = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  mocks.fetch.mockImplementationOnce(() => {
    started.resolve();
    return pending.promise;
  });
  t3.bounds(owner, rect);
  const original = t3.load(url);
  await started.promise;
  await t3.load(url.replace("4000", "4001"));
  pending.reject(new Error(url));
  await expect(original).rejects.toThrow(/^Unable to open local T3\.$/);
  const [view] = mocks.owner.contentView.children;
  expect(view?.webContents.loadURL.mock.calls).toEqual([["http://127.0.0.1:4001"]]);
  t3.dispose();
  expect(mocks.owner.contentView.children.size).toBe(0);
});

it("keeps the current document available if it cannot finish closing for a replacement", async () => {
  using t3 = setup();
  t3.bounds(owner, rect);
  await t3.load(url);
  const [old] = mocks.owner.contentView.children;
  old!.webContents.close.mockImplementationOnce(() => {
    old!.webContents.emit("will-prevent-unload");
  });
  await expect(t3.load(url.replace("4000", "4001"))).rejects.toThrow();
  expect([...mocks.owner.contentView.children]).toEqual([old]);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

it("rejects untrusted pairing targets and prevents non-web popup launches", async () => {
  using t3 = setup();
  for (const host of ["127.0.0.1.invalid", "127.0.0.1@example.org", "user@127.0.0.1"]) {
    await expect(t3.load(url.replace("127.0.0.1", host))).rejects.toThrow("Invalid local");
  }
  expect(mocks.fetch).not.toHaveBeenCalled();
  await t3.load(url);
  t3.bounds(owner, rect);
  const [view] = mocks.owner.contentView.children;
  const open = view!.webContents.setWindowOpenHandler.mock.calls.at(-1)![0];
  for (const target of [url, "file:///tmp/example", "custom://app", "https://user@example.org/"]) {
    expect(open({ url: target } as Electron.HandlerDetails)).toEqual({ action: "deny" });
  }
  expect(Electron.shell.openExternal).not.toHaveBeenCalled();
  const external = "https://example.invalid/setup";
  vi.mocked(Electron.shell.openExternal).mockRejectedValueOnce(new Error("Browser unavailable"));
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(open({ url: external } as Electron.HandlerDetails)).toEqual({ action: "deny" });
  }
  expect(vi.mocked(Electron.shell.openExternal).mock.calls).toEqual([[external], [external]]);
});

it("recovers a refused first navigation without repeating pairing or opening another guest", async () => {
  using t3 = setup();
  t3.bounds(owner, rect);
  mocks.navigate.mockRejectedValueOnce(
    Object.assign(new Error("refused"), { code: "ERR_CONNECTION_REFUSED" }),
  );
  await t3.load(url);
  const [view] = mocks.owner.contentView.children;
  expect(view?.webContents.loadURL).toHaveBeenCalledTimes(2);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  expect(mocks.mounted).toHaveBeenCalledTimes(1);
});

it("does not acknowledge an empty T3 document and permits manual Retry after exhaustion", async () => {
  using t3 = setup();
  t3.bounds(owner, rect);
  mocks.mounted.mockResolvedValue(false);
  await expect(t3.load(url)).rejects.toThrow("Unable to open local T3");
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  expect(mocks.navigate).toHaveBeenCalledTimes(2);
  expect(mocks.owner.contentView.children.size).toBe(0);
  mocks.mounted.mockResolvedValue(true);
  await t3.load(url);
  expect(mocks.owner.contentView.children.size).toBe(1);
  expect(mocks.navigate).toHaveBeenCalledTimes(3);
});

it("keeps the paired guest hidden until the replacement document mounts", async () => {
  using t3 = setup();
  const checking = Promise.withResolvers<void>();
  const mounted = Promise.withResolvers<boolean>();
  mocks.mounted.mockImplementationOnce(() => {
    checking.resolve();
    return mounted.promise;
  });
  t3.bounds(owner, rect);
  const opening = t3.load(url);
  await checking.promise;
  expect(mocks.owner.contentView.children.size).toBe(0);
  mounted.resolve(false);
  await opening;
  expect(mocks.owner.contentView.children.size).toBe(1);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  expect(mocks.navigate).toHaveBeenCalledTimes(2);
  await t3.load(url);
  expect(mocks.navigate).toHaveBeenCalledTimes(2);
});

it("never replays pairing on denial", async () => {
  using t3 = setup();
  mocks.fetch.mockResolvedValueOnce(Response.json({ authenticated: false }));
  const propose = vi.fn();
  await expect(
    t3.load(url, undefined, { recovery: { authorized: () => true, propose } }),
  ).rejects.toThrow("Unable to open local T3");
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(propose).not.toHaveBeenCalled();
});
