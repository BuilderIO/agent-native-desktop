// @effect-diagnostics nodeBuiltinImport:off -- Isolated local recorder fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeEvents from "node:events";
import { describe, it, expect, vi } from "vite-plus/test";
import type * as Electron from "electron";
import { createRecorderHost, recorderPosition } from "./RecorderHost.ts";

const mocks = vi.hoisted(() => ({
  window: vi.fn(),
  handle: vi.fn(),
  removeHandler: vi.fn(),
  register: vi.fn(),
  unregister: vi.fn(),
  isRegistered: vi.fn(),
  permission: vi.fn(),
  check: vi.fn(),
  display: vi.fn(),
  sources: vi.fn(),
  clipboard: vi.fn(),
}));
vi.mock("electron", () => ({
  BrowserWindow: function BrowserWindow(options: unknown) {
    return mocks.window(options);
  },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler: mocks.permission,
      setPermissionCheckHandler: mocks.check,
      setDisplayMediaRequestHandler: mocks.display,
    }),
  },
  ipcMain: { handle: mocks.handle, removeHandler: mocks.removeHandler },
  globalShortcut: {
    register: mocks.register,
    unregister: mocks.unregister,
    isRegistered: mocks.isRegistered,
  },
  screen: {
    getCursorScreenPoint: () => ({ x: 1000, y: 0 }),
    getDisplayNearestPoint: () => ({
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
  },
  desktopCapturer: { getSources: mocks.sources },
  clipboard: { writeText: mocks.clipboard },
  systemPreferences: { getMediaAccessStatus: () => "granted" },
}));

async function fixture(conflict = false) {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.isRegistered.mockReturnValue(conflict);
  mocks.register.mockReturnValue(true);
  const windows: ReturnType<typeof makeWindow>[] = [];
  function makeWindow(config: unknown) {
    const events = new NodeEvents.EventEmitter();
    const frame = {};
    let url = "";
    const window = Object.assign(events, {
      config,
      destroyed: false,
      webContents: Object.assign(new NodeEvents.EventEmitter(), {
        mainFrame: frame,
        getURL: () => url,
        send: vi.fn(),
        setWindowOpenHandler: vi.fn(),
      }),
      isDestroyed: () => window.destroyed,
      setVisibleOnAllWorkspaces: vi.fn(),
      setContentProtection: vi.fn(),
      setPosition: vi.fn(),
      showInactive: vi.fn(),
      hide: vi.fn(),
      loadFile: vi.fn(async (file: string, options: { hash: string }) => {
        url = `file://${file}#${options.hash}`;
      }),
      destroy: vi.fn(() => {
        window.destroyed = true;
        events.emit("closed");
      }),
    });
    return window;
  }
  mocks.window.mockImplementation((config) => {
    const window = makeWindow(config);
    windows.push(window);
    return window;
  });
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "recorder-test-"));
  const openClip = vi.fn();
  const onError = vi.fn();
  const registered = vi.fn();
  const cookies = new NodeEvents.EventEmitter();
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" }),
  );
  const session = { fetch, cookies } as unknown as Electron.Session;
  let selectedSession: Electron.Session | undefined = session;
  const host = await createRecorderHost({
    stateDir: dir,
    platform: "darwin",
    preload: "/fixture/preload.cjs",
    session: () => {
      if (!selectedSession) throw new Error("No session");
      return selectedSession;
    },
    openClip,
    registerWindow: registered,
    onError,
  });
  const invoke = (index: number, command: string, payload?: unknown) => {
    const window = windows[index]!;
    return mocks.handle.mock.calls[0]![1](
      { sender: window.webContents, senderFrame: window.webContents.mainFrame },
      command,
      payload,
    );
  };
  return {
    cookies,
    dir,
    fetch,
    clipboard: mocks.clipboard,
    revokeSession() {
      selectedSession = undefined;
    },
    host,
    windows,
    invoke,
    openClip,
    onError,
    registered,
    async [Symbol.asyncDispose]() {
      host.dispose();
      await NodeFSP.rm(dir, { recursive: true, force: true });
    },
  };
}

describe("recorder surfaces", () => {
  it("anchors at the tray and clamps on a negative-coordinate display", () => {
    expect(
      recorderPosition(
        { x: -5, y: 0, width: 20, height: 24 },
        { x: -1440, y: 25, width: 1440, height: 875 },
      ),
    ).toEqual({ x: -320, y: 30 });
    expect(
      recorderPosition(
        { x: -1440, y: 0, width: 20, height: 24 },
        { x: -1440, y: 25, width: 1440, height: 875 },
      ),
    ).toEqual({ x: -1440, y: 30 });
  });
  it("shows a sandboxed popover without opening a clip or focusing a main window", async () => {
    await using f = await fixture();
    await f.host.show({ x: 1000, y: 0, width: 22, height: 24 });
    expect(f.windows).toHaveLength(1);
    expect(f.windows[0]!.showInactive).toHaveBeenCalledOnce();
    expect(f.windows[0]!.setPosition).toHaveBeenCalledWith(851, 30);
    expect(f.registered).toHaveBeenCalledWith(f.windows[0]);
    expect(f.openClip).not.toHaveBeenCalled();
    expect(f.windows[0]!.config).toMatchObject({
      show: false,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
    });
  });
  it("routes floating controls to the recorder and destroys only its own surfaces", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: true });
    expect(f.windows).toHaveLength(3);
    expect(f.windows[0]!.hide).toHaveBeenCalledOnce();
    expect(f.windows[1]!.showInactive).toHaveBeenCalledOnce();
    expect(f.windows[2]!.showInactive).toHaveBeenCalledOnce();
    await f.invoke(1, "control", { action: "pause" });
    expect(f.windows[0]!.webContents.send).toHaveBeenCalledWith("desktop:clips-command", "pause");
    await expect(f.invoke(1, "upload", {})).rejects.toThrow("unavailable");
    await f.invoke(0, "idle");
    expect(f.windows[1]!.destroy).toHaveBeenCalledOnce();
    expect(f.windows[2]!.destroy).toHaveBeenCalledOnce();
    expect(f.windows[0]!.destroy).not.toHaveBeenCalled();
    f.host.dispose();
    f.host.dispose();
    expect(mocks.unregister).toHaveBeenCalledExactlyOnceWith("CommandOrControl+Shift+L");
  });
  it("rejects foreign callers and refuses display capture without an explicit selection", async () => {
    await using f = await fixture();
    await f.host.show();
    const handler = mocks.handle.mock.calls[0]![1];
    await expect(
      handler(
        { sender: { mainFrame: {}, getURL: () => "https://example.invalid" } },
        "sources",
        {},
      ),
    ).rejects.toThrow("Untrusted");
    const callback = vi.fn();
    mocks.display.mock.calls[0]![0]({ frame: f.windows[0]!.webContents.mainFrame }, callback);
    expect(callback).toHaveBeenCalledExactlyOnceWith({});
  });
  it("does not take over or unregister another owner's shortcut", async () => {
    await using f = await fixture(true);
    expect(mocks.register).not.toHaveBeenCalled();
    expect(f.onError).toHaveBeenCalledOnce();
    f.host.dispose();
    expect(mocks.unregister).not.toHaveBeenCalled();
  });
  it("keeps stopped bytes on disk before rejecting a revoked upload", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    f.revokeSession();
    f.host.invalidate();
    expect(f.windows[0]!.webContents.send).toHaveBeenCalledWith("desktop:clips-command", "revoke");
    const bytes = new Uint8Array([11, 12, 13]).buffer;
    await expect(
      f.invoke(0, "upload", { bytes, mimeType: "video/webm", durationMs: 1000 }),
    ).rejects.toThrow("workspace changed");
    const saved = (await NodeFSP.readdir(NodePath.join(f.dir, "clips-recorder"))).find((file) =>
      file.endsWith(".webm"),
    );
    expect(saved).toBeDefined();
    expect([...(await NodeFSP.readFile(NodePath.join(f.dir, "clips-recorder", saved!)))]).toEqual([
      11, 12, 13,
    ]);
    expect(f.fetch).toHaveBeenCalledOnce();
    expect(f.openClip).not.toHaveBeenCalled();
  });
  it("does not show controls that finish loading after revocation", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    const loaded = Promise.withResolvers<void>();
    const make = mocks.window.getMockImplementation()!;
    mocks.window.mockImplementationOnce((config) => {
      const window = make(config);
      window.loadFile.mockImplementation(() => loaded.promise);
      return window;
    });
    const recording = f.invoke(0, "recording", { camera: false });
    f.host.invalidate();
    loaded.resolve();
    await expect(recording).rejects.toThrow("workspace changed");
    expect(f.windows[1]!.showInactive).not.toHaveBeenCalled();
    expect(f.windows[1]!.destroy).toHaveBeenCalledOnce();
  });
  it("trims the recording title and forwards it in the retained capture metadata", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    await expect(
      f.invoke(0, "upload", {
        bytes,
        mimeType: "video/webm",
        durationMs: 1000,
        title: "  QA test run 7  ",
      }),
    ).rejects.toThrow("Invalid recording creation response");
    const entries = await NodeFSP.readdir(NodePath.join(f.dir, "clips-recorder"));
    const titles = await Promise.all(
      entries
        .filter((file) => file.endsWith(".json"))
        .map(async (file) => {
          const value = JSON.parse(
            await NodeFSP.readFile(NodePath.join(f.dir, "clips-recorder", file), "utf8"),
          ) as { title?: string };
          return value.title;
        }),
    );
    expect(titles).toContain("QA test run 7");
    expect(titles).toHaveLength(2);
    expect(titles.every((title) => title === "QA test run 7")).toBe(true);
  });
  it("rejects an invalid recording title before writing or uploading the capture", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    const fetches = f.fetch.mock.calls.length;
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    for (const title of ["   ", "bad\u0000title", "a".repeat(201)]) {
      await expect(
        f.invoke(0, "upload", { bytes, mimeType: "video/webm", durationMs: 1000, title }),
      ).rejects.toThrow("Invalid recording title");
    }
    const entries = await NodeFSP.readdir(NodePath.join(f.dir, "clips-recorder"));
    expect(entries.some((file) => file.endsWith(".webm"))).toBe(false);
    expect(f.fetch.mock.calls.length).toBe(fetches);
  });
  it("copies only the completed upload URL for the current session", async () => {
    await using f = await fixture();
    f.fetch.mockImplementation(async (url, init) => {
      if (url.includes("/_agent-native/auth/session"))
        return Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" });
      if (url.includes("create-recording")) {
        const body = JSON.parse(String(init?.body)) as { id: string };
        return Response.json({ result: { id: body.id, uploadMode: "buffered" } });
      }
      if (url.includes("/chunk"))
        return Response.json({
          ok: true,
          finalized: true,
          status: "ready",
          sourceSizeBytes: 4,
          durationMs: 1000,
        });
      throw new Error(`Unexpected fetch ${url}`);
    });
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
    const result = (await f.invoke(0, "upload", {
      bytes,
      mimeType: "video/webm",
      durationMs: 1000,
      title: "QA test run 7",
    })) as { url: string };
    expect(f.openClip).toHaveBeenCalledOnce();
    await f.invoke(0, "copyLink");
    expect(f.clipboard).toHaveBeenCalledExactlyOnceWith(result.url);
    await expect(f.invoke(0, "copyLink", { url: "https://evil.invalid/r/forged" })).rejects.toThrow(
      "Invalid recorder operation",
    );
    expect(f.clipboard).toHaveBeenCalledExactlyOnceWith(result.url);
    const copying = Promise.withResolvers<void>();
    f.clipboard.mockImplementationOnce(() => copying.promise);
    const pendingCopy = f.invoke(0, "copyLink");
    f.host.invalidate();
    copying.resolve();
    await expect(pendingCopy).rejects.toThrow("workspace changed");
    await expect(f.invoke(0, "copyLink")).rejects.toThrow("workspace changed");
    expect(f.clipboard).toHaveBeenCalledTimes(2);
    expect(f.clipboard).toHaveBeenNthCalledWith(2, result.url);
  });
  it("denies copying before a verified upload or from a non-recorder surface", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await expect(f.invoke(1, "copyLink")).rejects.toThrow("unavailable");
    await expect(f.invoke(0, "copyLink")).rejects.toThrow("No completed recording");
    expect(f.clipboard).not.toHaveBeenCalled();
    f.host.dispose();
    await expect(f.invoke(0, "copyLink")).rejects.toThrow();
    expect(f.clipboard).not.toHaveBeenCalled();
  });
  it("clears the completed link when a new capture starts or the recording is discarded", async () => {
    await using f = await fixture();
    f.fetch.mockImplementation(async (url, init) => {
      if (url.includes("/_agent-native/auth/session"))
        return Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" });
      if (url.includes("create-recording")) {
        const body = JSON.parse(String(init?.body)) as { id: string };
        return Response.json({ result: { id: body.id, uploadMode: "buffered" } });
      }
      if (url.includes("/chunk"))
        return Response.json({
          ok: true,
          finalized: true,
          status: "ready",
          sourceSizeBytes: 4,
          durationMs: 1000,
        });
      throw new Error(`Unexpected fetch ${url}`);
    });
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
    await f.invoke(0, "upload", { bytes, mimeType: "video/webm", durationMs: 1000 });
    await f.invoke(0, "copyLink");
    expect(f.clipboard).toHaveBeenCalledOnce();
    await f.invoke(0, "discardPending");
    await expect(f.invoke(0, "copyLink")).rejects.toThrow("No completed recording");
    expect(f.clipboard).toHaveBeenCalledOnce();
    await f.invoke(0, "upload", { bytes, mimeType: "video/webm", durationMs: 1000 });
    await f.invoke(0, "prepare");
    await expect(f.invoke(0, "copyLink")).rejects.toThrow("No completed recording");
    expect(f.clipboard).toHaveBeenCalledOnce();
  });
});
