import * as NodeEvents from "node:events";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it, vi } from "vite-plus/test";
import { createOpenDaw } from "./OpenDawApp.ts";
import { openDawOrigin } from "./OpenDawSource.ts";
import { verifyOpenDaw } from "./OpenDawVerify.ts";

const fromPath = vi.hoisted(() => vi.fn());
const prompt = vi.hoisted(() => vi.fn());
const microphone = vi.hoisted(() => vi.fn());
const mediaStatus = vi.hoisted(() => vi.fn(() => "granted"));
const startMidi = vi.hoisted(() =>
  vi.fn<typeof import("./OpenDawMidi.ts").startOpenDawMidi>().mockResolvedValue(true),
);
vi.mock("./OpenDawMidi.ts", () => ({ startOpenDawMidi: startMidi }));
const loadURL = vi.hoisted(() => vi.fn());
const executeJavaScriptInIsolatedWorld = vi.hoisted(() => vi.fn(async () => true));
const destroyWindow = vi.hoisted(() => vi.fn());
let host: unknown;
const windows = new WeakMap<object, unknown>();
vi.mock("electron", () => ({
  dialog: { showMessageBox: prompt },
  systemPreferences: { askForMediaAccess: microphone, getMediaAccessStatus: mediaStatus },
  session: { fromPath },
  BrowserWindow: class {
    static getAllWindows() {
      return [host];
    }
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
    on = vi.fn();
    isDestroyed = () => false;
    getContentBounds = () => ({ x: 0, y: 0, width: 1280, height: 800 });
    destroy = destroyWindow;
    constructor() {
      host = this;
      windows.set(this.webContents, this);
    }
    static fromWebContents(contents: object) {
      return windows.get(contents) ?? null;
    }
  },
  WebContentsView: class {
    constructor(options: { webPreferences: { session: Electron.Session } }) {
      Object.assign(this.webContents, { session: options.webPreferences.session });
    }
    #bounds = { x: 0, y: 0, width: 0, height: 0 };
    setBounds = vi.fn((rect: { x: number; y: number; width: number; height: number }) => {
      this.#bounds = rect;
    });
    getBounds = () => this.#bounds;
    webContents = Object.assign(new NodeEvents.EventEmitter(), {
      loadURL,
      getURL: () => openDawOrigin + "/",
      mainFrame: { origin: openDawOrigin, url: openDawOrigin + "/" },
      ipc: { handle: vi.fn() },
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
  startMidi.mockClear();
  prompt.mockReset().mockResolvedValue({ response: 0 });
  microphone.mockReset().mockResolvedValue(true);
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

it("keeps the private profile on reopen and denies device access to edited editions", async () => {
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
  const check = session.setPermissionCheckHandler.mock.lastCall![0];
  const request = session.setPermissionRequestHandler.mock.lastCall![0];
  expect(check(null, "media")).toBe(false);
  const answer = vi.fn();
  request(null, "media", answer);
  expect(answer).toHaveBeenCalledWith(false);
  request(null, "midi", answer);
  expect(answer).toHaveBeenLastCalledWith(false);
  await tab.close();
  expect(session.protocol.unhandle).toHaveBeenCalledExactlyOnceWith("https");
  await tab.open(owner);
  expect(activeDist).toHaveBeenCalledTimes(2);
  expect(session.listenerCount("will-download")).toBe(1);
  owner.emit("destroyed");
  await tab.close();
  expect(session.protocol.unhandle).toHaveBeenCalledTimes(2);
});

it("limits device consent to the original studio's visible main frame and exact device", async () => {
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  const { session, activeDist } = fixture();
  const { BrowserWindow } = await import("electron");
  const owner = new BrowserWindow().webContents;
  const tab = createOpenDaw({
    root: "/profile/opendaw",
    activeDist: async () => ({ ...(await activeDist()), unmodified: true }),
  });
  await tab.open(owner);
  tab.bounds(owner, { x: 0, y: 0, width: 900, height: 600 });
  const contents = tab.capture(owner)!;
  const check = session.setPermissionCheckHandler.mock.lastCall![0];
  const request = session.setPermissionRequestHandler.mock.lastCall![0];
  const frame = { requestingUrl: openDawOrigin + "/create", isMainFrame: true };
  const audio = { ...frame, securityOrigin: openDawOrigin, mediaTypes: ["audio"] };
  const probe = { ...frame, mediaType: "audio" };
  const ask = (permission: string, details: object, sender = contents) =>
    new Promise<boolean>((answer) => request(sender, permission, answer, details));
  expect(check(contents, "media", openDawOrigin, probe)).toBe(false);
  for (const details of [
    frame,
    { ...audio, isMainFrame: false },
    { ...audio, requestingUrl: "https://other.invalid" },
    { ...audio, securityOrigin: "https://other.invalid" },
    { ...audio, mediaTypes: [] },
    { ...audio, mediaTypes: ["audio", "video"] },
    { ...audio, mediaTypes: ["video"] },
  ])
    expect(await ask("media", details)).toBe(false);
  expect(await ask("media", audio, owner)).toBe(false);
  expect(await ask("display-capture", audio)).toBe(false);
  expect(await ask("midiSysex", frame)).toBe(false);
  expect(prompt).not.toHaveBeenCalled();
  expect(microphone).not.toHaveBeenCalled();
  prompt.mockResolvedValueOnce({ response: 1 });
  expect(await ask("media", audio)).toBe(false);
  expect(microphone).not.toHaveBeenCalled();
  const dismiss = Promise.withResolvers<{ response: number }>();
  prompt.mockResolvedValueOnce({ response: 0 }).mockReturnValueOnce(dismiss.promise);
  microphone.mockResolvedValueOnce(false);
  expect(await ask("media", audio)).toBe(false);
  expect(check(contents, "media", openDawOrigin, probe)).toBe(false);
  expect(prompt.mock.lastCall![0]).toBe(host);
  expect(prompt.mock.lastCall![1].detail).toContain("System Settings");
  dismiss.resolve({ response: 0 });
  prompt.mockClear();
  microphone.mockClear();
  expect(await Promise.all([ask("media", audio), ask("media", audio)])).toEqual([true, true]);
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(microphone).toHaveBeenCalledExactlyOnceWith("microphone");
  expect(check(contents, "media", openDawOrigin, probe)).toBe(true);
  expect(check(contents, "media", openDawOrigin, { ...probe, mediaType: "video" })).toBe(false);
  expect(check(contents, "media", "https://other.invalid", probe)).toBe(false);
  mediaStatus.mockReturnValueOnce("denied");
  expect(check(contents, "media", openDawOrigin, probe)).toBe(false);
  microphone.mockResolvedValueOnce(false);
  expect(await ask("media", audio)).toBe(false);
  expect(check(contents, "midi", openDawOrigin, frame)).toBe(false);
  expect(await ask("midi", frame)).toBe(false);
  const midi = vi.mocked(contents.ipc.handle).mock.lastCall![1];
  const event = {
    sender: contents,
    senderFrame: contents.mainFrame,
  } as Electron.IpcMainInvokeEvent;
  expect(await midi({ ...event, senderFrame: null })).toBe(false);
  prompt.mockResolvedValueOnce({ response: 1 });
  expect(await midi(event)).toBe(false);
  expect(startMidi).not.toHaveBeenCalled();
  expect(await midi(event)).toBe(true);
  expect(startMidi).toHaveBeenCalledTimes(1);
  startMidi.mock.lastCall![3]();
  expect(await midi(event)).toBe(true);
  expect(startMidi).toHaveBeenCalledTimes(2);
  const lifetime = vi.mocked(startMidi).mock.lastCall![1];
  expect(check(contents, "midiSysex", openDawOrigin, frame)).toBe(false);
  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  expect(lifetime.aborted).toBe(true);
  expect(check(contents, "media", openDawOrigin, probe)).toBe(false);
  const stale = ask("media", audio);
  await tab.close();
  expect(await stale).toBe(false);
});

it("serializes device prompts and cancels a keyboard that becomes hidden during startup", async () => {
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  const { session, activeDist } = fixture();
  const { BrowserWindow } = await import("electron");
  const owner = new BrowserWindow().webContents;
  const tab = createOpenDaw({
    root: "/profile/opendaw",
    activeDist: async () => ({ ...(await activeDist()), unmodified: true }),
  });
  await tab.open(owner);
  const rect = { x: 0, y: 0, width: 900, height: 600 };
  tab.bounds(owner, rect);
  const contents = tab.capture(owner)!;
  const request = session.setPermissionRequestHandler.mock.lastCall![0];
  const midi = vi.mocked(contents.ipc.handle).mock.lastCall![1];
  const event = {
    sender: contents,
    senderFrame: contents.mainFrame,
  } as Electron.IpcMainInvokeEvent;
  const first = Promise.withResolvers<{ response: number }>();
  prompt.mockReturnValueOnce(first.promise);
  const audio = new Promise<boolean>((answer) =>
    request(contents, "media", answer, {
      requestingUrl: openDawOrigin + "/",
      isMainFrame: true,
      securityOrigin: openDawOrigin,
      mediaTypes: ["audio"],
    }),
  );
  startMidi.mockImplementationOnce(async () => {
    tab.bounds(owner, null);
    return true;
  });
  const keyboard = midi(event);
  await Promise.resolve();
  expect(prompt).toHaveBeenCalledTimes(1);
  first.resolve({ response: 1 });
  expect(await audio).toBe(false);
  expect(await keyboard).toBe(false);
  expect(startMidi.mock.lastCall![1].aborted).toBe(true);
  tab.bounds(owner, rect);
  expect(await midi(event)).toBe(true);
  expect(startMidi).toHaveBeenCalledTimes(2);
  await tab.close();
  expect(startMidi.mock.lastCall![1].aborted).toBe(true);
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
    unmodified: true,
    dir: "/edition",
    id: "edition-1",
    preview: false,
    verifyAsset: () => true,
  });
  expect(result).toEqual({ isolated: true, storagePersisted: true, workletSampleRate: 48_000 });
  expect(executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(3);
  expect(destroyWindow).toHaveBeenCalledTimes(1);
});
