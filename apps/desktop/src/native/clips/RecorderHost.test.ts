// oxlint-disable effecttsgo/node-builtin-import -- Isolated local recorder fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeEvents from "node:events";
import { describe, it, expect, vi } from "vite-plus/test";
import type * as Electron from "electron";
import { createRecorderHost, recorderPosition } from "./RecorderHost.ts";
import { localModWorkActive } from "../../electron/LocalModActivity.ts";
import { SettingsError } from "./SettingsBackend.ts";
import { createLocalFeatureConfigServices } from "./LocalFeatureConfigServices.ts";
import type { FeatureConfig } from "./SettingsServices.ts";

vi.mock("node:fs/promises", async (loadFs) => {
  const actual = await loadFs<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open) };
});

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
  dialog: vi.fn(),
  shellOpenPath: vi.fn(),
  media: vi.fn(),
  askMedia: vi.fn(),
  relaunch: vi.fn(),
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
    getAllDisplays: () => [],
    getPrimaryDisplay: () => ({ id: 1 }),
    getCursorScreenPoint: () => ({ x: 1000, y: 0 }),
    getDisplayNearestPoint: () => ({
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
  },
  desktopCapturer: { getSources: mocks.sources },
  clipboard: { writeText: mocks.clipboard },
  dialog: { showSaveDialog: mocks.dialog },
  systemPreferences: { getMediaAccessStatus: mocks.media, askForMediaAccess: mocks.askMedia },
  shell: { openPath: mocks.shellOpenPath },
  app: {
    getPath: (name: string) => `/fixture/${name}`,
    getVersion: () => "0.0.0",
    getName: () => "QA",
  },
}));

async function fixture(
  conflict = false,
  settings?: Parameters<typeof createRecorderHost>[0]["settings"],
  serviceBaseUrl?: string,
  preferences?: Record<string, unknown>,
  activeWindowContext?: Parameters<typeof createRecorderHost>[0]["activeWindowContext"],
  hostOptions?: {
    onRecordingStatus?: Parameters<typeof createRecorderHost>[0]["onRecordingStatus"];
  },
) {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.isRegistered.mockReturnValue(conflict);
  mocks.register.mockReturnValue(true);
  mocks.media.mockReturnValue("granted");
  mocks.askMedia.mockResolvedValue(true);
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
      setSize: vi.fn(),
      setBounds: vi.fn(),
      getBounds: () => ({
        x: 10,
        y: 20,
        width: (config as { width: number }).width,
        height: (config as { height: number }).height,
      }),
      setIgnoreMouseEvents: vi.fn(),
      showInactive: vi.fn(),
      isVisible: vi.fn(() => true),
      isFocused: vi.fn(() => false),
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
  // Saved preferences must exist BEFORE the host is created: the host reads them at launch.
  if (preferences) {
    await NodeFSP.mkdir(NodePath.join(dir, "clips-recorder"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(dir, "clips-recorder", "settings.json"),
      JSON.stringify(preferences),
    );
  }
  const openClip = vi.fn();
  const openLibrary = vi.fn();
  const openSettings = vi.fn();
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
    openLibrary,
    openSettings,
    relaunchApp: mocks.relaunch,
    registerWindow: registered,
    onError,
    ...(settings ? { settings } : {}),
    ...(serviceBaseUrl ? { serviceBaseUrl } : {}),
    ...(activeWindowContext ? { activeWindowContext } : {}),
    ...(hostOptions?.onRecordingStatus ? { onRecordingStatus: hostOptions.onRecordingStatus } : {}),
  });
  let token: string | undefined;
  const invoke = async (index: number, command: string, payload?: unknown) => {
    const window = windows[index]!;
    const producer = [
      "countdown",
      "selectRegion",
      "recording",
      "status",
      "captureEnded",
      "finishing",
      "idle",
      "discardPending",
      "discardCapture",
      "appendCapture",
      "upload",
      "pendingCaptureState",
      "releasePending",
    ].includes(command);
    const fields = producer
      ? { ...(payload as Record<string, unknown> | undefined), captureToken: token }
      : payload;
    const result = await mocks.handle.mock.calls[0]![1](
      { sender: window.webContents, senderFrame: window.webContents.mainFrame },
      command,
      fields,
    );
    if (command === "prepare") token = result.captureToken;
    return result;
  };
  return {
    cookies,
    dir,
    fetch,
    clipboard: mocks.clipboard,
    revokeSession() {
      selectedSession = undefined;
    },
    selectOriginalSession() {
      selectedSession = session;
    },
    replaceSession(next?: Electron.Session) {
      // A new Session object for the same signed-in identity: the shell re-resolved its app
      // session (native-qa 11/3 14:20), which must not be mistaken for a workspace change.
      selectedSession = next ?? ({ fetch, cookies } as unknown as Electron.Session);
    },
    host,
    windows,
    invoke,
    openClip,
    openLibrary,
    openSettings,
    onError,
    registered,
    async spoolFile() {
      const entries = await NodeFSP.readdir(NodePath.join(dir, "clips-recorder"));
      const name = entries.find((file) => file.endsWith(".webm"));
      return name ? NodePath.join(dir, "clips-recorder", name) : undefined;
    },
    async [Symbol.asyncDispose]() {
      host.dispose();
      await NodeFSP.rm(dir, { recursive: true, force: true });
    },
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function stoppedUpload(f: Fixture, bytes = new Uint8Array([9, 8, 7, 6, 5]).buffer) {
  await f.invoke(0, "prepare");
  await f.invoke(0, "recording", { camera: false });
  await expect(
    f.invoke(0, "upload", { bytes, mimeType: "video/webm", durationMs: 1000 }),
  ).rejects.toThrow("Invalid recording creation response");
  return f.spoolFile();
}

describe("recorder surfaces", () => {
  it("keeps recorder resizing and navigation confined to its trusted popover", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "resize", { height: 342 });
    expect(f.windows[0]!.setSize).toHaveBeenLastCalledWith(320, 342);
    await f.invoke(0, "resize", { height: 10_000 });
    expect(f.windows[0]!.setSize).toHaveBeenLastCalledWith(320, 875);
    await f.invoke(0, "resize", { height: 0 });
    expect(f.windows[0]!.setSize).toHaveBeenLastCalledWith(320, 180);
    await expect(f.invoke(0, "resize", { height: Number.NaN })).rejects.toThrow(
      "Invalid recorder operation",
    );
    await f.invoke(0, "library");
    await f.invoke(0, "settings");
    expect(f.openLibrary).toHaveBeenCalledOnce();
    expect(f.openSettings).toHaveBeenCalledOnce();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await expect(f.invoke(1, "resize", { height: 400 })).rejects.toThrow(
      "Recorder operation unavailable",
    );
    await expect(f.invoke(1, "library")).rejects.toThrow("Recorder operation unavailable");
    await expect(f.invoke(1, "settings")).rejects.toThrow("Recorder operation unavailable");
    expect(f.openLibrary).toHaveBeenCalledOnce();
    expect(f.openSettings).toHaveBeenCalledOnce();
  });
  it("fetches the auth session at the shared base origin when Clips is mounted under a path", async () => {
    await using f = await fixture(false, undefined, "https://labs.agent-native.com/clips");
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    const urls = f.fetch.mock.calls.map(([url]) => String(url));
    expect(urls).toContain("https://labs.agent-native.com/_agent-native/auth/session");
  });

  // Source authStatus (app.tsx 1263): the popover's start button waits for "authed" while
  // local recording mode is off. The host reports the real session so the chrome can disable it.
  it("reports the signed-in account to the popover's auth status request", async () => {
    await using f = await fixture();
    await f.host.show();
    await expect(f.invoke(0, "authStatus")).resolves.toEqual({ authed: true });
  });

  it("reports signed-out when the auth session answers 401", async () => {
    await using f = await fixture();
    f.fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await f.host.show();
    await expect(f.invoke(0, "authStatus")).resolves.toEqual({ authed: false });
  });

  it("reports signed-out when the auth session cannot be reached", async () => {
    await using f = await fixture();
    f.fetch.mockRejectedValueOnce(new Error("offline"));
    await f.host.show();
    await expect(f.invoke(0, "authStatus")).resolves.toEqual({ authed: false });
  });

  it("defaults to the primary display and grants only requested system audio", async () => {
    await using f = await fixture();
    await f.host.show();
    const other = { id: "screen:other", name: "Other", display_id: "2" };
    const primary = { id: "screen:primary", name: "Primary", display_id: "1" };
    mocks.sources.mockResolvedValue([other, primary]);
    await expect(f.invoke(0, "sources", { kind: "screen" })).resolves.toEqual([
      { id: primary.id, name: primary.name },
      { id: other.id, name: other.name },
    ]);
    await f.invoke(0, "select", { id: primary.id, systemAudio: true });
    const callback = vi.fn();
    const grant = mocks.display.mock.calls[0]![0];
    grant({ frame: f.windows[0]!.webContents.mainFrame, audioRequested: true }, callback);
    expect(callback).toHaveBeenLastCalledWith({ video: primary, audio: "loopback" });
    grant({ frame: f.windows[0]!.webContents.mainFrame, audioRequested: false }, callback);
    expect(callback).toHaveBeenLastCalledWith({ video: primary });
    await f.invoke(0, "select", { id: primary.id, systemAudio: false });
    grant({ frame: f.windows[0]!.webContents.mainFrame, audioRequested: true }, callback);
    expect(callback).toHaveBeenLastCalledWith({ video: primary });
  });
  it.each(["not-determined", "unknown"])(
    "requests screen access before listing sources when status is %s",
    async (initialStatus) => {
      await using f = await fixture();
      await f.host.show();
      mocks.media.mockReturnValue(initialStatus);
      mocks.sources.mockImplementation(async () => {
        mocks.media.mockReturnValue("granted");
        return [{ id: "screen:primary", name: "Primary", display_id: "1" }];
      });
      await expect(f.invoke(0, "sources", { kind: "screen" })).resolves.toEqual([
        { id: "screen:primary", name: "Primary" },
      ]);
      expect(mocks.sources).toHaveBeenCalledOnce();
    },
  );
  it.each(["denied", "restricted"])(
    "does not enumerate sources after screen access was %s",
    async (status) => {
      await using f = await fixture();
      await f.host.show();
      mocks.media.mockReturnValue(status);
      await expect(f.invoke(0, "sources", { kind: "window" })).rejects.toThrow(
        "Screen recording permission required",
      );
      expect(mocks.sources).not.toHaveBeenCalled();
    },
  );
  it.each(["not-determined", "denied"])(
    "keeps an ungranted screen request visible when enumeration leaves status %s",
    async (status) => {
      await using f = await fixture();
      await f.host.show();
      mocks.media.mockReturnValue("not-determined");
      mocks.sources.mockImplementation(async () => {
        mocks.media.mockReturnValue(status);
        return [{ id: "screen:primary", name: "Primary", display_id: "1" }];
      });
      await expect(f.invoke(0, "sources", { kind: "screen" })).rejects.toThrow(
        "Screen recording permission required",
      );
      expect(mocks.sources).toHaveBeenCalledOnce();
    },
  );
  it("classifies a rejected OS request as a permission failure, preserving granted capture errors", async () => {
    await using f = await fixture();
    await f.host.show();
    mocks.media.mockReturnValue("not-determined");
    mocks.sources.mockImplementation(async () => {
      mocks.media.mockReturnValue("denied");
      throw new Error("Failed to get sources.");
    });
    await expect(f.invoke(0, "sources", { kind: "screen" })).rejects.toThrow(
      "Screen recording permission required",
    );
    mocks.media.mockReturnValue("granted");
    mocks.sources.mockRejectedValue(new Error("Capture service unavailable"));
    await expect(f.invoke(0, "sources", { kind: "screen" })).rejects.toThrow(
      "Capture service unavailable",
    );
  });
  it("requests screen permission only from the trusted recorder popover", async () => {
    await using f = await fixture();
    await f.host.show();
    mocks.media.mockReturnValue("not-determined");
    mocks.sources.mockImplementation(async () => {
      mocks.media.mockReturnValue("granted");
      return [];
    });
    await expect(f.invoke(0, "requestScreenPermission")).resolves.toBe(true);
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await expect(f.invoke(1, "requestScreenPermission")).rejects.toThrow("unavailable");
    expect(mocks.sources).toHaveBeenCalledOnce();
  });
  it("relaunches only from the trusted idle recorder and protects pending capture", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "relaunchRecorderApp");
    expect(mocks.relaunch).toHaveBeenCalledOnce();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await expect(f.invoke(0, "relaunchRecorderApp")).rejects.toThrow("Finish or discard");
    await expect(f.invoke(1, "relaunchRecorderApp")).rejects.toThrow("unavailable");
    expect(mocks.relaunch).toHaveBeenCalledOnce();
  });
  it("does not relaunch while a stopped recording is still finishing", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await f.invoke(0, "finishing", { durationMs: 1000 });
    await expect(f.invoke(0, "relaunchRecorderApp")).rejects.toThrow("Finish or discard");
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });
  it("protects retained live capture after the session is invalidated", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await f.invoke(0, "appendCapture", {
      bytes: new Uint8Array([1, 2, 3]).buffer,
      sequence: 0,
      mimeType: "video/webm",
      durationMs: 1000,
    });
    f.host.invalidate();
    await expect(f.invoke(0, "relaunchRecorderApp")).rejects.toThrow("Finish or discard");
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });
  it("allows relaunch after an empty preparation is stopped", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "idle");
    await f.invoke(0, "relaunchRecorderApp");
    expect(mocks.relaunch).toHaveBeenCalledOnce();
  });
  it("allows relaunch after captured bytes are discarded", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await f.invoke(0, "appendCapture", {
      bytes: new Uint8Array([1, 2, 3]).buffer,
      sequence: 0,
      mimeType: "video/webm",
      durationMs: 1000,
    });
    await f.invoke(0, "finishing", { durationMs: 1000 });
    await f.invoke(0, "discardCapture");
    await f.invoke(0, "relaunchRecorderApp");
    expect(mocks.relaunch).toHaveBeenCalledOnce();
  });
  it("allows relaunch after discarding pending captured bytes", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await f.invoke(0, "appendCapture", {
      bytes: new Uint8Array([1, 2, 3]).buffer,
      sequence: 0,
      mimeType: "video/webm",
      durationMs: 1000,
    });
    await f.invoke(0, "idle");
    await f.invoke(0, "discardPending");
    await f.invoke(0, "relaunchRecorderApp");
    expect(mocks.relaunch).toHaveBeenCalledOnce();
  });
  it("allows pending discard after a live capture was uploaded", async () => {
    await using f = await fixture();
    f.fetch.mockImplementation(async (url, init) => {
      if (url.includes("/_agent-native/auth/session"))
        return Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" });
      if (url.includes("create-recording")) {
        const body = JSON.parse(String(init?.body)) as { id: string };
        return Response.json({ result: { id: body.id, uploadMode: "buffered" } });
      }
      if (url.includes("/chunk") && new URL(url).searchParams.get("isFinal") === "0")
        return Response.json({
          ok: true,
          finalized: false,
          index: Number(new URL(url).searchParams.get("index")),
          bytes: (init!.body as Uint8Array).byteLength,
        });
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
    await f.invoke(0, "appendCapture", {
      bytes,
      sequence: 0,
      mimeType: "video/webm",
      durationMs: 1000,
    });
    await f.invoke(0, "upload", { bytes, mimeType: "video/webm", durationMs: 1000 });
    await f.invoke(0, "discardPending");
    await f.invoke(0, "relaunchRecorderApp");
    expect(mocks.relaunch).toHaveBeenCalledOnce();
  });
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
    f.windows[1]!.isVisible.mockReturnValue(false);
    await expect(f.invoke(1, "overlayState")).resolves.toMatchObject({ visible: false });
    f.windows[1]!.isVisible.mockReturnValue(true);
    await expect(f.invoke(1, "overlayState")).resolves.toMatchObject({ visible: true });
    await f.invoke(1, "control", { action: "pause" });
    expect(f.windows[0]!.webContents.send).toHaveBeenCalledWith("desktop:clips-command", "pause");
    await expect(f.invoke(1, "upload", {})).rejects.toThrow("unavailable");
    await f.invoke(0, "idle");
    expect(f.windows[1]!.destroy).toHaveBeenCalledOnce();
    expect(f.windows[2]!.destroy).toHaveBeenCalledOnce();
    expect(f.windows[0]!.destroy).not.toHaveBeenCalled();
    f.host.dispose();
    f.host.dispose();
    // The whole recording shortcut set is registered at launch and released on dispose (the
    // popover accelerator has no default, so it is absent).
    expect(mocks.unregister.mock.calls).toEqual([
      ["CommandOrControl+Shift+L"],
      ["Alt+Shift+P"],
      ["Alt+Shift+R"],
      ["Alt+Shift+C"],
    ]);
  });
  it("keeps camera controls on the camera window and closes only its camera", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: true, cameraDeviceId: "selected-camera" });
    expect(f.windows[2]!.config).toMatchObject({ width: 216, height: 256 });
    await expect(f.invoke(2, "bubble", { operation: "getState" })).resolves.toMatchObject({
      size: "small",
      cameraDeviceId: "selected-camera",
    });
    await expect(f.invoke(0, "bubble", { operation: "close" })).rejects.toThrow();
    await f.invoke(2, "bubble", { operation: "size", size: "medium" });
    expect(f.windows[2]!.setBounds).toHaveBeenLastCalledWith({
      x: 10,
      y: -52,
      width: 288,
      height: 328,
    });
    await expect(f.invoke(2, "bubble", { operation: "close" })).resolves.toBeUndefined();
    expect(f.windows[2]!.destroy).toHaveBeenCalledOnce();
    expect(f.windows[1]!.destroy).not.toHaveBeenCalled();
    expect(f.windows[0]!.webContents.send).toHaveBeenCalledWith(
      "desktop:clips-command",
      "camera-off",
    );
  });
  it("allows the empty media list emitted by display capture only for its owned recorder", async () => {
    await using f = await fixture();
    await f.host.show();
    const handler = mocks.permission.mock.calls[0]![0];
    const callback = vi.fn();
    handler(f.windows[0]!.webContents, "media", callback, { mediaTypes: [] });
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(true));
    expect(mocks.askMedia).not.toHaveBeenCalled();
    const foreign = vi.fn();
    handler({ getURL: () => "https://example.invalid" }, "media", foreign, { mediaTypes: [] });
    expect(foreign).toHaveBeenCalledWith(false);
  });
  // Source app.tsx 4887/4895 + 7355/8913: the Settings > Other sheet opens the drafts folder and the
  // log folder. Those commands used to fall through to SettingsServices, which the shipped app cannot
  // serve, so both controls were dead.
  it("opens the drafts and log folders for the settings rows", async () => {
    const services = {
      action: async () => {
        throw new Error("services.action must not be used when the host can open the folder");
      },
    };
    await using f = await fixture(false, {
      services: services as never,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
    });
    mocks.shellOpenPath.mockResolvedValue("");
    await f.host.show();
    await f.invoke(0, "settings");
    await expect(f.invoke(1, "settings", { operation: "drafts.open" })).resolves.toMatchObject({
      ok: true,
    });
    await expect(f.invoke(1, "settings", { operation: "logs.open" })).resolves.toMatchObject({
      ok: true,
    });
    const opened = mocks.shellOpenPath.mock.calls.map(([path]) => String(path));
    expect(opened).toHaveLength(2);
    expect(opened[0]).toContain("clips-recorder");
    expect(opened[1]).toContain("logs");
  });

  // Source lib/recorder.ts showRegionGuidesForRecording + clips/mod.rs show_region_guides: the saved
  // outlines are drawn while a recording runs. The setting and the editor existed; nothing drew them.
  it("rejects an old settings read without idling a newer recording", async () => {
    const config = Promise.withResolvers<FeatureConfig>();
    const reading = Promise.withResolvers<void>();
    let delay = false;
    const services = {
      ...createLocalFeatureConfigServices({ stateDir: "/unused-fixture" }),
      getFeatureConfig: async () => {
        if (!delay) return {};
        reading.resolve();
        return config.promise;
      },
    };
    await using f = await fixture(false, {
      services,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
    });
    await f.host.show();
    await f.invoke(0, "prepare");
    delay = true;
    const recording = f.invoke(0, "recording", { camera: true });
    const result = recording.then(
      () => "resolved",
      () => "rejected",
    );
    await reading.promise;
    await vi.waitFor(() => expect(f.windows[1]!.showInactive).toHaveBeenCalled());
    f.host.invalidate();
    await f.invoke(0, "discardPending");
    await f.invoke(0, "prepare");
    delay = false;
    await f.invoke(0, "recording", { camera: false });
    config.resolve({
      regionGuides: {
        enabled: true,
        rects: [{ id: "guide-1", x: 0.2, y: 0.2, width: 0.3, height: 0.3 }],
      },
    });
    expect(await result).toBe("rejected");
    expect(f.windows).toHaveLength(3);
    expect(f.windows[2]!.isDestroyed()).toBe(false);
    expect((await f.invoke(2, "overlayState")).lifetime).toBe("recording");
  });
  it("does not recreate recording overlays after finishing during a settings read", async () => {
    const config = Promise.withResolvers<FeatureConfig>();
    const reading = Promise.withResolvers<void>();
    let delay = false;
    const services = {
      ...createLocalFeatureConfigServices({ stateDir: "/unused-fixture" }),
      getFeatureConfig: async () => {
        if (!delay) return {};
        reading.resolve();
        return config.promise;
      },
    };
    await using f = await fixture(false, {
      services,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
    });
    await f.host.show();
    await f.invoke(0, "prepare");
    delay = true;
    const recording = f.invoke(0, "recording", { camera: true });
    await reading.promise;
    await vi.waitFor(() => expect(f.windows[1]!.showInactive).toHaveBeenCalled());
    await f.invoke(0, "finishing", { durationMs: 1000 });
    config.resolve({
      regionGuides: {
        enabled: true,
        rects: [{ id: "guide-1", x: 0.2, y: 0.2, width: 0.3, height: 0.3 }],
      },
    });
    await recording;
    expect(f.windows).toHaveLength(2);
    expect((await f.invoke(1, "overlayState")).lifetime).toBe("finishing");
  });
  it.each(["guides", "border"])(
    "does not continue startup after finishing during a %s load",
    async (mode) => {
      const services = {
        getFeatureConfig: async () => ({
          regionGuides: {
            enabled: true,
            rects:
              mode === "guides" ? [{ id: "guide-1", x: 0.2, y: 0.2, width: 0.3, height: 0.3 }] : [],
          },
        }),
      };
      await using f = await fixture(false, {
        services: services as never,
        openSignIn: async () => {},
        login: { get: () => false, set: () => {} },
      });
      await f.host.show();
      await f.invoke(0, "prepare");
      const loaded = Promise.withResolvers<void>();
      const loading = Promise.withResolvers<void>();
      const make = mocks.window.getMockImplementation()!;
      mocks.window.mockImplementation((config) => {
        const window = make(config);
        const load = window.loadFile.getMockImplementation()!;
        window.loadFile.mockImplementation(async (...args: unknown[]) => {
          await load(...args);
          if (window.webContents.getURL().endsWith(`#${mode}`)) {
            loading.resolve();
            await loaded.promise;
          }
        });
        return window;
      });
      const recording = f.invoke(0, "recording", {
        camera: true,
        region: { x: 0.1, y: 0.1, width: 0.7, height: 0.6 },
      });
      const result = recording.then(
        () => "resolved",
        () => "rejected",
      );
      await loading.promise;
      const overlay = f.windows[2]!;
      await f.invoke(0, "finishing", { durationMs: 1000 });
      loaded.resolve();
      expect(await result).toBe("resolved");
      expect(overlay.isDestroyed()).toBe(true);
      expect(overlay.setBounds).not.toHaveBeenCalled();
      expect(overlay.showInactive).not.toHaveBeenCalled();
      expect(f.windows).toHaveLength(3);
      expect((await f.invoke(1, "overlayState")).lifetime).toBe("finishing");
    },
  );

  it.each(["guides", "border"])(
    "does not idle a newer capture after revocation during a %s load",
    async (mode) => {
      let showGuides = true;
      const services = {
        getFeatureConfig: async () => ({
          regionGuides: {
            enabled: true,
            rects:
              showGuides && mode === "guides"
                ? [{ id: "guide-1", x: 0.2, y: 0.2, width: 0.3, height: 0.3 }]
                : [],
          },
        }),
      };
      await using f = await fixture(false, {
        services: services as never,
        openSignIn: async () => {},
        login: { get: () => false, set: () => {} },
      });
      await f.host.show();
      await f.invoke(0, "prepare");
      const loaded = Promise.withResolvers<void>();
      const loading = Promise.withResolvers<void>();
      const make = mocks.window.getMockImplementation()!;
      mocks.window.mockImplementation((config) => {
        const window = make(config);
        const load = window.loadFile.getMockImplementation()!;
        window.loadFile.mockImplementation(async (...args: unknown[]) => {
          await load(...args);
          if (window.webContents.getURL().endsWith(`#${mode}`)) {
            loading.resolve();
            await loaded.promise;
          }
        });
        return window;
      });
      const recording = f.invoke(0, "recording", {
        camera: true,
        region: { x: 0.1, y: 0.1, width: 0.7, height: 0.6 },
      });
      const result = recording.then(
        () => "resolved",
        () => "rejected",
      );
      await loading.promise;
      const overlay = f.windows[2]!;
      f.host.invalidate();
      await f.invoke(0, "discardPending");
      await f.invoke(0, "prepare");
      showGuides = false;
      await f.invoke(0, "recording", { camera: false });
      loaded.resolve();
      expect(await result).toBe("rejected");
      expect(overlay.isDestroyed()).toBe(true);
      expect(overlay.setBounds).not.toHaveBeenCalled();
      expect(overlay.showInactive).not.toHaveBeenCalled();
      expect(f.windows).toHaveLength(4);
      expect(f.windows[3]!.isDestroyed()).toBe(false);
      expect((await f.invoke(3, "overlayState")).lifetime).toBe("recording");
    },
  );

  it("draws the saved region guides while a recording runs and clears them after", async () => {
    const rect = { id: "guide-1", x: 0.2, y: 0.2, width: 0.3, height: 0.3 };
    const services = {
      getFeatureConfig: async () => ({ regionGuides: { enabled: true, rects: [rect] } }),
    };
    await using f = await fixture(false, {
      services: services as never,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
    });
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    const guides = await vi.waitFor(() => {
      const window = f.windows.find((candidate) =>
        candidate.webContents.getURL().endsWith("#guides"),
      );
      expect(window).toBeDefined();
      return window!;
    });
    expect(guides.showInactive).toHaveBeenCalled();
    await expect(f.invoke(f.windows.indexOf(guides), "overlayState")).resolves.toMatchObject({
      rects: [rect],
    });
    await f.invoke(1, "idle").catch(() => {});
    await f.invoke(0, "idle");
    await vi.waitFor(() => expect(guides.destroy).toHaveBeenCalled());
  });

  // Orchestrator 11/6: the recording lifetime is observable through the controls window's overlayState, and the
  // page's status command - the only thing that knows a recording paused - drives those transitions.
  it.each(["recording", "paused", "finishing"])(
    "ignores repeated recording admission while %s",
    async (phase) => {
      await using f = await fixture();
      await f.host.show();
      await f.invoke(0, "prepare");
      await f.invoke(0, "recording", { camera: false });
      const controls = f.windows[1]!;
      if (phase === "paused") await f.invoke(0, "status", { phase: "paused", elapsedMs: 1000 });
      if (phase === "finishing") await f.invoke(0, "finishing", { durationMs: 1000 });
      const positions = controls.setPosition.mock.calls.length;
      const requests = f.fetch.mock.calls.length;
      await f.invoke(0, "recording", { camera: false });
      expect(controls.setPosition).toHaveBeenCalledTimes(positions);
      expect(f.fetch).toHaveBeenCalledTimes(requests);
      expect((await f.invoke(1, "overlayState")).lifetime).toBe(phase);
    },
  );
  it("publishes the recording lifetime and follows the page's pause and resume", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    // overlayState is served to overlay windows only, so the controls window (index 1) is the caller.
    const lifetime = () =>
      f.invoke(1, "overlayState").then((state) => (state as { lifetime?: string }).lifetime);
    expect(await lifetime()).toBe("recording");
    await f.invoke(0, "status", { phase: "paused", elapsedMs: 1200, micLevel: 0 });
    expect(await lifetime()).toBe("paused");
    await f.invoke(0, "status", { phase: "recording", elapsedMs: 1500, micLevel: 0 });
    expect(await lifetime()).toBe("recording");
    await f.invoke(0, "finishing", { durationMs: 1500 });
    expect(await lifetime()).toBe("finishing");
    await f.invoke(0, "idle");
    // The controls window is gone after idle, which is the observable end of the lifetime here.
    expect(f.windows[1]!.destroy).toHaveBeenCalled();
  });

  // Source clips/mod.rs:1140-1155 reconcile_region_guides: outside a recording the outlines stay up only
  // when "keep guides visible" is on, and every feature-config save re-runs the check (config.rs:388).
  it("keeps the guides on screen between recordings only when asked to", async () => {
    let config: Record<string, unknown> = {
      regionGuides: {
        enabled: true,
        alwaysVisible: true,
        rects: [{ id: "g", x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
      },
    };
    const services = {
      getFeatureConfig: async () => config,
      setFeatureConfig: async (_session: unknown, next: unknown) => {
        config = next as Record<string, unknown>;
      },
    };
    await using f = await fixture(false, {
      services: services as never,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
    });
    await f.host.show();
    const guides = await vi.waitFor(() => {
      const window = f.windows.findLast((candidate) =>
        candidate.webContents.getURL().endsWith("#guides"),
      );
      expect(window).toBeDefined();
      return window!;
    });
    const state = (await mocks.handle.mock.calls[0]![1](
      { sender: guides.webContents, senderFrame: guides.webContents.mainFrame },
      "overlayState",
      undefined,
    )) as { rects: unknown[] };
    expect(state.rects).toEqual([{ id: "g", x: 0.1, y: 0.1, width: 0.2, height: 0.2 }]);
    await f.invoke(0, "settings");
    const settingsIndex = f.windows.findIndex((candidate) =>
      candidate.webContents.getURL().endsWith("#settings"),
    );
    expect(settingsIndex).toBeGreaterThan(-1);
    await expect(
      f.invoke(settingsIndex, "settings", {
        operation: "feature.patch",
        patch: { regionGuides: { alwaysVisible: false } },
      }),
    ).resolves.toMatchObject({ ok: true });
    await vi.waitFor(() => expect(guides.destroy).toHaveBeenCalled());
  });

  // Source lib.rs:107-160 schedule_popover_dismissal + config.rs:161-163: a blur hides the popover only
  // while "Hide when inactive" is on (the source default), so turning that row off must keep it open.
  it("respects Hide when inactive when the popover loses focus", async () => {
    const cases: { preferences?: Record<string, unknown>; hides: boolean }[] = [
      { hides: true },
      { preferences: { hideWhenInactive: false }, hides: false },
      { preferences: { hideWhenInactive: true }, hides: true },
    ];
    for (const { preferences, hides } of cases) {
      await using f = await fixture(false, undefined, undefined, preferences);
      await f.host.show();
      const popover = f.windows[0]!;
      popover.hide.mockClear();
      popover.emit("blur");
      if (hides) expect(popover.hide).toHaveBeenCalled();
      else expect(popover.hide).not.toHaveBeenCalled();
    }
  });

  // Source util.rs:340-356 reapply_capture_exclusion_to_overlays + config.rs:383-388: every recorder
  // window is capture-excluded unless "Show Clips in screen captures" is on, the guides and region border
  // stay excluded either way, and a change applies immediately. The port excluded everything but the
  // popover, always, so the setting did nothing and the popover leaked into recordings.
  it("follows the Show Clips in screen captures setting per window", async () => {
    let config: Record<string, unknown> = {
      regionGuides: {
        enabled: true,
        alwaysVisible: true,
        rects: [{ id: "g", x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
      },
    };
    const services = {
      getFeatureConfig: async () => config,
      setFeatureConfig: async (_session: unknown, next: unknown) => {
        config = next as Record<string, unknown>;
      },
    };
    await using f = await fixture(false, {
      services: services as never,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
    });
    await f.host.show();
    const popover = f.windows[0]!;
    const guides = await vi.waitFor(() => {
      const window = f.windows.findLast((candidate) =>
        candidate.webContents.getURL().endsWith("#guides"),
      );
      expect(window).toBeDefined();
      return window!;
    });
    // Default is off in the source (config.rs:239): both windows are excluded from captures.
    await vi.waitFor(() => expect(popover.setContentProtection).toHaveBeenLastCalledWith(true));
    expect(guides.setContentProtection).toHaveBeenLastCalledWith(true);
    await f.invoke(0, "settings");
    const settingsIndex = f.windows.findIndex((candidate) =>
      candidate.webContents.getURL().endsWith("#settings"),
    );
    await expect(
      f.invoke(settingsIndex, "settings", {
        operation: "feature.patch",
        patch: { showInScreenCapture: true },
      }),
    ).resolves.toMatchObject({ ok: true });
    // On: the popover may appear in recordings, the private guides window never does.
    await vi.waitFor(() => expect(popover.setContentProtection).toHaveBeenLastCalledWith(false));
    expect(guides.setContentProtection).toHaveBeenLastCalledWith(true);
  });

  // Source clips/mod.rs:1156 + tray.rs:379: "Edit" opens a guide editor window; the editor reads the
  // saved guides and saves them back into the feature config. The port had the editable component but
  // nothing routed to it, so the settings button answered with the unavailable-services sentence.
  it("opens the region guide editor, saves the guides and closes it", async () => {
    const services = {
      getFeatureConfig: async () => ({
        regionGuides: { rects: [{ id: "guide-1", x: 0.1, y: 0.2, width: 0.3, height: 0.4 }] },
      }),
      setFeatureConfig: async (_session: unknown, config: unknown) => {
        saved = config as Record<string, unknown>;
      },
    };
    let saved: Record<string, unknown> | undefined;
    await using f = await fixture(false, {
      services: services as never,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
    });
    await f.host.show();
    await f.invoke(0, "openRegionGuideEditor");
    const editor = await vi.waitFor(() => {
      const window = f.windows.find((candidate) =>
        candidate.webContents.getURL().endsWith("#guides-editor"),
      );
      expect(window).toBeDefined();
      return window!;
    });
    expect(editor.showInactive).toHaveBeenCalled();
    await expect(f.invoke(f.windows.indexOf(editor), "regionGuides")).resolves.toMatchObject({
      rects: [{ id: "guide-1", x: 0.1, y: 0.2, width: 0.3, height: 0.4 }],
    });
    await expect(
      f.invoke(f.windows.indexOf(editor), "saveRegionGuides", {
        rects: [
          { id: "guide-1", x: 0.2, y: 0.3, width: 0.1, height: 0.1 },
          { id: "bad", x: 2, y: 0, width: 0.1, height: 0.1 },
        ],
      }),
    ).resolves.toBeUndefined();
    expect(saved).toMatchObject({
      regionGuides: { rects: [{ id: "guide-1", x: 0.2, y: 0.3, width: 0.1, height: 0.1 }] },
    });
    // Saving does not destroy the sender inside its own invoke; the editor asks to close itself next.
    expect(editor.destroy).not.toHaveBeenCalled();
    await f.invoke(f.windows.indexOf(editor), "closeRegionGuideEditor");
    await vi.waitFor(() => expect(editor.destroy).toHaveBeenCalled());
  });

  // Source app.tsx 4517-4533 cancelStart: the cancel accelerator during the countdown cancels the
  // start attempt (nothing is recorded yet), instead of asking to discard a recording that never began.
  it("cancels the start attempt when the cancel accelerator is pressed during the countdown", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    const overlay = f.invoke(0, "countdown");
    const press = mocks.register.mock.calls.find(([value]) => value === "Alt+Shift+C")?.[1];
    expect(press).toBeTypeOf("function");
    press!();
    await expect(overlay).resolves.toBe(false);
    expect(f.windows[0]!.webContents.send).not.toHaveBeenCalledWith(
      "desktop:clips-command",
      "confirm-delete",
    );
  });

  // Source record.tsx 3775-3798: during the countdown the restart accelerator asks the popover to
  // restart this attempt (it cancels the overlay itself, after setting its restart flag), and nothing
  // is discarded because nothing has been recorded.
  it("asks the popover to restart the countdown from the restart accelerator", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    const overlay = f.invoke(0, "countdown");
    const press = mocks.register.mock.calls.find(([value]) => value === "Alt+Shift+R")?.[1];
    press!();
    expect(f.windows[0]!.webContents.send).toHaveBeenCalledWith(
      "desktop:clips-command",
      "restart-countdown",
    );
    // The countdown stays open until the popover asks for the cancel, so no restart can be lost.
    let settled = false;
    void overlay.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await f.invoke(0, "control", { action: "cancel-countdown" });
    await expect(overlay).resolves.toBe(false);
  });

  // Once a recording is running the same accelerator asks before discarding what is on disk.
  it("asks to discard when the cancel accelerator is pressed while recording", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    const press = mocks.register.mock.calls.find(([value]) => value === "Alt+Shift+C")?.[1];
    press!();
    expect(f.windows[1]!.webContents.send).toHaveBeenCalledWith(
      "desktop:clips-command",
      "confirm-delete",
    );
  });

  // Source shortcuts.rs record_start_stop_shortcuts: Cmd/Ctrl+Shift+L is start/stop, not popover.
  it("stops a live recording from the record shortcut, and opens the recorder when idle", async () => {
    await using f = await fixture();
    const press = () => {
      const entry = mocks.register.mock.calls.find(
        ([value]) => value === "CommandOrControl+Shift+L",
      );
      expect(entry).toBeTruthy();
      entry![1]();
    };
    await f.host.show();
    press();
    expect(f.windows[0]!.showInactive).toHaveBeenCalled();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    const controls = f.windows[1]!;
    controls.webContents.send.mockClear();
    press();
    expect(controls.webContents.send).toHaveBeenCalledWith("desktop:clips-command", "stop");
  });

  // SettingsHost refuses a shortcut preference unless the host supplies shortcutAction, and
  // production passed none, so every shortcut row failed with "unavailable". RecorderHost supplies it.
  it("saves a settings shortcut and refuses the shell's voice key", async () => {
    const services = {
      readSignIn: async () => ({ serverHost: "fixture.invalid", serverReachable: true }),
    } as unknown as import("./SettingsServices.ts").SettingsServices;
    await using f = await fixture(false, {
      services,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
    });
    await f.host.show();
    await f.invoke(0, "settings");
    await expect(
      f.invoke(1, "settings", {
        operation: "preference.set",
        key: "recordShortcut",
        value: "Ctrl+Shift+9",
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      f.invoke(1, "settings", {
        operation: "preference.set",
        key: "voiceCustomShortcut",
        value: "Ctrl+Shift+7",
      }),
    ).resolves.toMatchObject({ ok: false, code: "unavailable" });
    expect(mocks.register.mock.calls.find(([value]) => value === "Ctrl+Shift+9")).toBeTruthy();
  });

  // Source shortcuts.rs record_start_stop_shortcuts + app.tsx set_custom_shortcuts: the saved
  // start/stop and popover accelerators belong to the app, not to the Settings window, which is created
  // lazily - registering them there alone lost them until Clips Settings had been opened in that run.
  it("registers the saved start/stop and popover accelerators at launch", async () => {
    await using f = await fixture(false, undefined, undefined, {
      recordShortcut: "Ctrl+Shift+9",
      popoverShortcut: "Ctrl+Shift+8",
    });
    const accelerated = mocks.register.mock.calls.map(([value]) => value);
    expect(accelerated).toContain("Ctrl+Shift+9");
    expect(accelerated).toContain("Ctrl+Shift+8");
    expect(accelerated).not.toContain("CommandOrControl+Shift+L");
    f.host.dispose();
  });

  // A saved replacement must not leave the launch accelerator live beside the new one.
  it("keeps exactly one live start/stop accelerator when Settings saves a replacement", async () => {
    const services = {
      readSignIn: async () => ({ serverHost: "fixture.invalid", serverReachable: true }),
    } as unknown as import("./SettingsServices.ts").SettingsServices;
    await using f = await fixture(
      false,
      { services, openSignIn: async () => {}, login: { get: () => false, set: () => {} } },
      undefined,
      {
        recordShortcut: "Ctrl+Shift+9",
      },
    );
    await f.host.show();
    await f.invoke(0, "settings");
    await expect(
      f.invoke(1, "settings", {
        operation: "preference.set",
        key: "recordShortcut",
        value: "Ctrl+Shift+5",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.unregister).toHaveBeenCalledWith("Ctrl+Shift+9");
    const accelerated = mocks.register.mock.calls.map(([value]) => value);
    expect(accelerated).toContain("Ctrl+Shift+5");
    expect(accelerated.filter((value) => value === "Ctrl+Shift+5")).toHaveLength(1);
  });

  it.each([
    { failure: "occupied", saved: "Ctrl+Shift+9" },
    { failure: "refused", saved: "Ctrl+Shift+9" },
    { failure: "occupied", saved: "" },
    { failure: "refused", saved: "" },
  ] as const)(
    "preserves launch shortcut $saved when replacement is $failure",
    async ({ failure, saved }) => {
      const services = {} as import("./SettingsServices.ts").SettingsServices;
      await using f = await fixture(
        false,
        { services, openSignIn: async () => {}, login: { get: () => false, set: () => {} } },
        undefined,
        { recordShortcut: saved },
      );
      const live = new Map(mocks.register.mock.calls.map(([value, callback]) => [value, callback]));
      const previous = saved || "CommandOrControl+Shift+L";
      const original = live.get(previous);
      expect(original).toBeTypeOf("function");
      const other = vi.fn();
      if (failure === "occupied") live.set("Ctrl+Shift+5", other);
      mocks.isRegistered.mockImplementation((value) => live.has(value));
      mocks.unregister.mockImplementation((value) => live.delete(value));
      mocks.register.mockImplementation((value, callback) => {
        if (live.has(value) || (failure === "refused" && value === "Ctrl+Shift+5")) return false;
        live.set(value, callback);
        return true;
      });
      await f.host.show();
      await f.invoke(0, "settings");
      await expect(
        f.invoke(1, "settings", {
          operation: "preference.set",
          key: "recordShortcut",
          value: "Ctrl+Shift+5",
        }),
      ).resolves.toMatchObject({
        ok: false,
        code: failure === "occupied" ? "invalid" : "operation_failed",
      });
      expect(live.get(previous)).toBe(original);
      expect(
        JSON.parse(
          await NodeFSP.readFile(NodePath.join(f.dir, "clips-recorder", "settings.json"), "utf8"),
        ),
      ).toMatchObject({ recordShortcut: saved });
      if (failure === "occupied") expect(live.get("Ctrl+Shift+5")).toBe(other);
      const shown = f.windows[0]!.showInactive.mock.calls.length;
      live.get(previous)!();
      await vi.waitFor(() =>
        expect(f.windows[0]!.showInactive.mock.calls.length).toBeGreaterThan(shown),
      );
      f.host.dispose();
      expect(live.has(previous)).toBe(false);
      if (failure === "occupied") expect(live.get("Ctrl+Shift+5")).toBe(other);
    },
  );

  it.each([
    { key: "recordShortcut", boundary: "cookie" },
    { key: "popoverShortcut", boundary: "cookie" },
    { key: "recordShortcut", boundary: "invalidate" },
    { key: "popoverShortcut", boundary: "invalidate" },
  ] as const)("keeps $key live after settings scope $boundary", async ({ key, boundary }) => {
    await using f = await fixture(false, {
      services: {} as import("./SettingsServices.ts").SettingsServices,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
    });
    const live = new Map(mocks.register.mock.calls.map(([value, callback]) => [value, callback]));
    mocks.isRegistered.mockImplementation((value) => live.has(value));
    mocks.unregister.mockImplementation((value) => live.delete(value));
    mocks.register.mockImplementation((value, callback) => {
      if (live.has(value)) return false;
      live.set(value, callback);
      return true;
    });
    await f.host.show();
    await f.invoke(0, "settings");
    await expect(
      f.invoke(1, "settings", { operation: "preference.set", key, value: "Ctrl+Shift+9" }),
    ).resolves.toMatchObject({ ok: true });
    if (boundary === "cookie") f.cookies.emit("changed", {}, { httpOnly: true });
    else f.host.invalidate();
    expect(f.windows[1]!.destroyed).toBe(true);
    expect(live.get("Ctrl+Shift+9")).toBeTypeOf("function");
    const shown = f.windows[0]!.showInactive.mock.calls.length;
    live.get("Ctrl+Shift+9")!();
    await vi.waitFor(() =>
      expect(f.windows[0]!.showInactive.mock.calls.length).toBeGreaterThan(shown),
    );
    await f.invoke(0, "settings");
    await expect(
      f.invoke(2, "settings", { operation: "preference.set", key, value: "Ctrl+Shift+9" }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      f.invoke(2, "settings", { operation: "preference.set", key, value: "Ctrl+Shift+8" }),
    ).resolves.toMatchObject({ ok: true });
    expect(live.has("Ctrl+Shift+9")).toBe(false);
    expect(live.get("Ctrl+Shift+8")).toBeTypeOf("function");
    expect(
      JSON.parse(
        await NodeFSP.readFile(NodePath.join(f.dir, "clips-recorder", "settings.json"), "utf8"),
      ),
    ).toMatchObject({ [key]: "Ctrl+Shift+8" });
    f.host.dispose();
    expect(live.has("Ctrl+Shift+8")).toBe(false);
  });

  it.each(["none", "same", "different"] as const)(
    "rolls back an unpersisted shortcut with %s superseding save",
    async (superseding) => {
      await using f = await fixture(
        false,
        {
          services: {} as import("./SettingsServices.ts").SettingsServices,
          openSignIn: async () => {},
          login: { get: () => false, set: () => {} },
        },
        undefined,
        { recordShortcut: "Ctrl+Shift+8" },
      );
      const live = new Map(mocks.register.mock.calls.map(([value, callback]) => [value, callback]));
      mocks.isRegistered.mockImplementation((value) => live.has(value));
      mocks.unregister.mockImplementation((value) => live.delete(value));
      mocks.register.mockImplementation((value, callback) => {
        if (live.has(value)) return false;
        live.set(value, callback);
        return true;
      });
      const original = live.get("Ctrl+Shift+8");
      await f.host.show();
      await f.invoke(0, "settings");
      const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let blocked = false;
      vi.mocked(NodeFSP.open).mockImplementation(async (...args) => {
        if (String(args[0]).endsWith(".tmp") && !blocked) {
          blocked = true;
          entered.resolve();
          await release.promise;
        }
        return fs.open(...args);
      });
      try {
        const saving = f.invoke(1, "settings", {
          operation: "preference.set",
          key: "recordShortcut",
          value: "Ctrl+Shift+9",
        });
        await entered.promise;
        f.cookies.emit("changed", {}, { httpOnly: true });
        const expected =
          superseding === "none"
            ? "Ctrl+Shift+8"
            : superseding === "same"
              ? "Ctrl+Shift+9"
              : "Ctrl+Shift+7";
        if (superseding !== "none") {
          await f.invoke(0, "settings");
          await expect(
            f.invoke(2, "settings", {
              operation: "preference.set",
              key: "recordShortcut",
              value: expected,
            }),
          ).resolves.toMatchObject({ ok: true });
        }
        release.resolve();
        await expect(saving).resolves.toMatchObject({ ok: false, code: "session_changed" });
        if (superseding === "none") {
          expect(live.has("Ctrl+Shift+9")).toBe(false);
          expect(live.get("Ctrl+Shift+8")).toBe(original);
        } else {
          expect(live.has("Ctrl+Shift+8")).toBe(false);
          expect(live.get(expected)).toBeTypeOf("function");
        }
        expect(
          JSON.parse(
            await NodeFSP.readFile(NodePath.join(f.dir, "clips-recorder", "settings.json"), "utf8"),
          ),
        ).toMatchObject({ recordShortcut: expected });
      } finally {
        release.resolve();
        vi.mocked(NodeFSP.open).mockImplementation(fs.open);
      }
    },
  );

  it.each([false, true])(
    "preserves the custom shortcut if restoring its default fails (settings-owned %s)",
    async (settingsOwned) => {
      await using f = await fixture(
        false,
        {
          services: {} as import("./SettingsServices.ts").SettingsServices,
          openSignIn: async () => {},
          login: { get: () => false, set: () => {} },
        },
        undefined,
        { recordShortcut: "Ctrl+Shift+8" },
      );
      const live = new Map(mocks.register.mock.calls.map(([value, callback]) => [value, callback]));
      mocks.isRegistered.mockImplementation((value) => live.has(value));
      mocks.unregister.mockImplementation((value) => live.delete(value));
      mocks.register.mockImplementation((value, callback) => {
        if (live.has(value) || value === "CommandOrControl+Shift+L") return false;
        live.set(value, callback);
        return true;
      });
      await f.host.show();
      await f.invoke(0, "settings");
      if (settingsOwned)
        await expect(
          f.invoke(1, "settings", {
            operation: "preference.set",
            key: "recordShortcut",
            value: "Ctrl+Shift+9",
          }),
        ).resolves.toMatchObject({ ok: true });
      const previous = settingsOwned ? "Ctrl+Shift+9" : "Ctrl+Shift+8";
      const original = live.get(previous);
      expect(original).toBeTypeOf("function");
      await expect(
        f.invoke(1, "settings", { operation: "preference.set", key: "recordShortcut", value: "" }),
      ).resolves.toMatchObject({ ok: false, code: "operation_failed" });
      expect(live.get(previous)).toBe(original);
      expect(live.has("CommandOrControl+Shift+L")).toBe(false);
      expect(
        JSON.parse(
          await NodeFSP.readFile(NodePath.join(f.dir, "clips-recorder", "settings.json"), "utf8"),
        ),
      ).toMatchObject({ recordShortcut: previous });
      const shown = f.windows[0]!.showInactive.mock.calls.length;
      live.get(previous)!();
      await vi.waitFor(() =>
        expect(f.windows[0]!.showInactive.mock.calls.length).toBeGreaterThan(shown),
      );
      f.host.dispose();
      expect(live.has(previous)).toBe(false);
    },
  );

  // Clearing the saved value falls back to the source default rather than leaving no start/stop key.
  it("restores the default start/stop accelerator when the saved one is cleared", async () => {
    const services = {
      readSignIn: async () => ({ serverHost: "fixture.invalid", serverReachable: true }),
    } as unknown as import("./SettingsServices.ts").SettingsServices;
    await using f = await fixture(
      false,
      { services, openSignIn: async () => {}, login: { get: () => false, set: () => {} } },
      undefined,
      {
        recordShortcut: "Ctrl+Shift+9",
      },
    );
    await f.host.show();
    await f.invoke(0, "settings");
    await expect(
      f.invoke(1, "settings", { operation: "preference.set", key: "recordShortcut", value: "" }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.unregister).toHaveBeenCalledWith("Ctrl+Shift+9");
    expect(mocks.register.mock.calls.map(([value]) => value)).toContain("CommandOrControl+Shift+L");
  });

  // Source app.tsx set_custom_shortcuts: pause/cancel are saved preferences, not fixed defaults, and
  // they are registered when the app starts rather than when a recording starts.
  it("registers the saved pause and cancel shortcuts instead of the defaults", async () => {
    await using f = await fixture(false, undefined, undefined, {
      pauseShortcut: "Alt+Shift+9",
      cancelShortcut: "Alt+Shift+8",
    });
    const accelerated = mocks.register.mock.calls.map(([value]) => value);
    expect(accelerated).toContain("Alt+Shift+9");
    expect(accelerated).toContain("Alt+Shift+8");
    expect(accelerated).not.toContain("Alt+Shift+P");
    expect(accelerated).not.toContain("Alt+Shift+C");
    expect(accelerated).toContain("Alt+Shift+R");
    f.host.dispose();
  });

  // Storage, local recording mode and the session can change while the popover is hidden, so showing
  // it must ask for a re-read instead of leaving what was true at load.
  it("asks the popover to re-read the host state when it is shown", async () => {
    const f = await fixture();
    await f.host.show();
    expect(f.windows[0]!.webContents.send).toHaveBeenCalledWith(
      "desktop:clips-command",
      "refreshState",
    );
  });

  it("asks for an undetermined microphone grant and stops after a denial", async () => {
    await using f = await fixture();
    await f.host.show();
    const handler = mocks.permission.mock.calls[0]![0];
    const callback = vi.fn();
    mocks.media.mockReturnValue("not-determined");
    handler(f.windows[0]!.webContents, "media", callback, { mediaTypes: ["audio"] });
    expect(mocks.askMedia).toHaveBeenCalledWith("microphone");
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(true));
    mocks.media.mockReturnValue("denied");
    const denied = vi.fn();
    handler(f.windows[0]!.webContents, "media", denied, { mediaTypes: ["audio"] });
    await vi.waitFor(() => expect(denied).toHaveBeenCalledWith(false));
    expect(mocks.askMedia).toHaveBeenCalledTimes(1);
    const foreign = vi.fn();
    handler({ getURL: () => "https://example.invalid" }, "media", foreign, {
      mediaTypes: ["video"],
    });
    expect(foreign).toHaveBeenCalledWith(false);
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
  it("watches recovery identity changes even before a recording has been prepared", async () => {
    await using f = await fixture();
    await f.host.show();
    await expect(f.invoke(0, "recoveryList")).resolves.toEqual([]);
    expect(f.cookies.listenerCount("changed")).toBe(1);
    f.cookies.emit("changed", {}, { httpOnly: true });
    expect(f.windows[0]!.webContents.send).toHaveBeenCalledWith("desktop:clips-command", "revoke");
    expect(f.cookies.listenerCount("changed")).toBe(0);
  });
  // Source app.tsx 4504-4517: the SessionExpiredBanner's "Sign in again" re-checks the shared session and opens the
  // sign-in surface when it is still signed out. The host's show() path performs that check, so the command lands on
  // it rather than repeating the check a second time.
  it("sends the session-expired banner's button to the sign-in surface when the session is still out", async () => {
    await using f = await fixture(false, {
      services: {
        readSignIn: async () => ({ serverHost: "fixture.invalid", serverReachable: true }),
      } as unknown as import("./SettingsServices.ts").SettingsServices,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
      accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
    });
    f.fetch.mockImplementation(async () => Response.json({ email: "qa-test@example.invalid" }));
    await f.host.show();
    expect(f.windows[0]!.webContents.getURL()).toMatch(/#popover$/);
    // Signed out again: the button must leave the person at sign-in, not silently return to the recorder.
    f.fetch.mockImplementation(async () => Response.json({ error: "Not authenticated" }));
    await f.invoke(0, "reconnectSession");
    expect(f.windows.at(-1)!.webContents.getURL()).toMatch(/#sign-in$/);
  });

  it("opens the source sign-in surface when the selected shared session is signed out", async () => {
    await using f = await fixture(false, {
      services: {
        readSignIn: async () => ({ serverHost: "fixture.invalid", serverReachable: true }),
      } as unknown as import("./SettingsServices.ts").SettingsServices,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
      accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
    });
    f.fetch.mockImplementation(async () => Response.json({ error: "Not authenticated" }));
    await f.host.show();
    expect(f.windows[0]!.webContents.getURL()).toMatch(/#sign-in$/);
    expect(f.windows[0]!.config).toEqual(expect.objectContaining({ width: 320, height: 374 }));
    expect(f.fetch).toHaveBeenCalledOnce();
  });
  it("closes settings on an account-cookie change even when the browser session object stays the same", async () => {
    const readSignIn = vi.fn(async () => ({
      serverHost: "fixture.invalid",
      serverReachable: true,
    }));
    await using f = await fixture(false, {
      services: { readSignIn } as unknown as import("./SettingsServices.ts").SettingsServices,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
      accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
    });
    await f.host.show();
    await f.invoke(0, "settings");
    expect(f.windows[1]!.config).toEqual(expect.objectContaining({ width: 720, height: 562 }));
    await expect(f.invoke(1, "settings", { operation: "signin.snapshot" })).resolves.toEqual({
      ok: true,
      value: { serverHost: "fixture.invalid", serverReachable: true },
    });
    f.cookies.emit("changed", {}, { httpOnly: false });
    expect(f.windows[1]!.destroyed).toBe(false);
    f.cookies.emit("changed", {}, { httpOnly: true });
    expect(f.windows[1]!.destroyed).toBe(true);
    await expect(f.invoke(1, "settings", { operation: "signin.snapshot" })).rejects.toThrow(
      "Untrusted",
    );
    expect(readSignIn).toHaveBeenCalledOnce();
  });
  it("loads Clips Settings when a preference cookie changes during the snapshot", async () => {
    await using f = await fixture(
      false,
      {
        services: {
          readSnapshot: async () => {
            throw new SettingsError("unavailable");
          },
          getFeatureConfig: async () => ({ voiceEnabled: false }),
        } as unknown as import("./SettingsServices.ts").SettingsServices,
        openSignIn: async () => {},
        login: { get: () => false, set: () => {} },
      },
      "https://labs.agent-native.com/clips",
    );
    await f.host.show();
    await f.invoke(0, "settings");
    f.fetch.mockImplementation(async (url) => {
      f.cookies.emit("changed", {}, { domain: "labs.agent-native.com", httpOnly: false });
      return url.endsWith("/auth/session")
        ? Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" })
        : Response.json({ result: { values: {} } });
    });
    await expect(f.invoke(1, "settings", { operation: "snapshot" })).resolves.toMatchObject({
      ok: true,
      value: { advanced: { signedInAs: "qa@example.invalid" } },
    });
    expect(f.windows[1]!.destroyed).toBe(false);
  });
  it("opens advanced settings in its initial document load", async () => {
    await using f = await fixture(false, {
      services: {} as import("./SettingsServices.ts").SettingsServices,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
      accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
    });
    await f.host.show();
    await f.invoke(0, "settings");
    expect(f.windows[1]!.webContents.getURL()).toMatch(/#settings$/);
    await f.invoke(1, "settingsNavigate", { destination: "settings-server" });
    expect(f.windows[2]!.loadFile).toHaveBeenCalledOnce();
    expect(f.windows[2]!.webContents.getURL()).toMatch(/#settings\?tab=advanced$/);
    expect(f.windows[2]!.showInactive).toHaveBeenCalledOnce();
  });
  it.each(["cookie", "replacement", "disposed"] as const)(
    "does not show advanced settings after its document load outlives %s",
    async (boundary) => {
      await using f = await fixture(false, {
        services: {} as import("./SettingsServices.ts").SettingsServices,
        openSignIn: async () => {},
        login: { get: () => false, set: () => {} },
        accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
      });
      await f.host.show();
      await f.invoke(0, "settings");
      expect(f.windows[1]!.webContents.getURL()).toMatch(/#settings$/);
      const loading = Promise.withResolvers<void>();
      const loaded = Promise.withResolvers<void>();
      const make = mocks.window.getMockImplementation()!;
      mocks.window.mockImplementationOnce((config) => {
        const window = make(config);
        const load = window.loadFile.getMockImplementation()!;
        window.loadFile.mockImplementation(async (...args: unknown[]) => {
          await load(...args);
          if (window.loadFile.mock.calls.length === 1) {
            loading.resolve();
            await loaded.promise;
          }
        });
        return window;
      });
      const opening = f.invoke(1, "settingsNavigate", { destination: "settings-server" }).then(
        () => "resolved",
        () => "rejected",
      );
      await loading.promise;
      const stale = f.windows[2]!;
      if (boundary === "cookie") f.cookies.emit("changed", {}, { httpOnly: true });
      else if (boundary === "disposed") f.host.dispose();
      else await f.invoke(0, "settings");
      loaded.resolve();
      await opening;
      expect(stale.showInactive).not.toHaveBeenCalled();
      expect(stale.isDestroyed()).toBe(true);
      if (boundary === "replacement") {
        expect(f.windows[3]!.isDestroyed()).toBe(false);
        expect(f.windows[3]!.showInactive).toHaveBeenCalledOnce();
      }
    },
  );
  it.each([false, true])(
    "recovers from a rejected advanced settings load with replacement=%s",
    async (replace) => {
      await using f = await fixture(false, {
        services: {} as import("./SettingsServices.ts").SettingsServices,
        openSignIn: async () => {},
        login: { get: () => false, set: () => {} },
        accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
      });
      await f.host.show();
      await f.invoke(0, "settings");
      expect(f.windows[1]!.webContents.getURL()).toMatch(/#settings$/);
      const loading = Promise.withResolvers<void>();
      const loaded = Promise.withResolvers<void>();
      const make = mocks.window.getMockImplementation()!;
      mocks.window.mockImplementationOnce((config) => {
        const window = make(config);
        const load = window.loadFile.getMockImplementation()!;
        window.loadFile.mockImplementation(async (...args: unknown[]) => {
          await load(...args);
          if (window.loadFile.mock.calls.length === 1) {
            loading.resolve();
            await loaded.promise;
          }
        });
        return window;
      });
      const opening = f.invoke(1, "settingsNavigate", { destination: "settings-server" });
      const outcome = opening.catch((error: unknown) => error);
      await loading.promise;
      const stale = f.windows[2]!;
      if (replace) await f.invoke(0, "settings");
      loaded.reject(new Error("Advanced document failed"));
      expect(await outcome).toEqual(new Error("Advanced document failed"));
      expect(stale.isDestroyed()).toBe(true);
      expect(stale.showInactive).not.toHaveBeenCalled();
      if (!replace) await f.invoke(0, "settings");
      expect(f.windows).toHaveLength(4);
      expect(f.windows[3]!.isDestroyed()).toBe(false);
      expect(f.windows[3]!.showInactive).toHaveBeenCalledOnce();
    },
  );
  const settingsOnly = {
    services: {} as import("./SettingsServices.ts").SettingsServices,
    openSignIn: async () => {},
    login: { get: () => false, set: () => {} },
    accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
  };
  it("replaces a settings window whose account changed with sign-in instead of a dead end", async () => {
    await using f = await fixture(false, settingsOnly);
    await f.host.show();
    await f.invoke(0, "settings");
    const stale = f.windows[1]!;
    expect(stale.webContents.getURL()).toMatch(/#settings$/);
    f.fetch.mockResolvedValue(new Response(null, { status: 401 }));
    f.replaceSession();
    await expect(f.invoke(1, "settings", { operation: "snapshot" })).resolves.toEqual({
      ok: false,
      code: "session_changed",
    });
    expect(stale.isDestroyed()).toBe(true);
    await vi.waitFor(() => expect(f.windows).toHaveLength(3));
    const signIn = f.windows[2]!;
    expect(signIn.webContents.getURL()).toMatch(/#sign-in$/);
    await vi.waitFor(() => expect(signIn.showInactive).toHaveBeenCalledOnce());
    expect(signIn.isDestroyed()).toBe(false);
    await expect(
      f.invoke(2, "settingsNavigate", { destination: "close" }),
    ).resolves.toBeUndefined();
    expect(signIn.isDestroyed()).toBe(true);
  });
  it.each([false, true])(
    "closes a frameless settings window on request with staleAccount=%s",
    async (stale) => {
      await using f = await fixture(false, settingsOnly);
      await f.host.show();
      await f.invoke(0, "settings");
      const settings = f.windows[1]!;
      if (stale) f.replaceSession();
      const fetches = f.fetch.mock.calls.length;
      await expect(
        f.invoke(1, "settingsNavigate", { destination: "close" }),
      ).resolves.toBeUndefined();
      expect(settings.isDestroyed()).toBe(true);
      expect(f.windows).toHaveLength(2);
      expect(f.fetch.mock.calls.length).toBe(fetches);
    },
  );
  it("keeps the app in the Dock when recorder windows join every workspace", async () => {
    await using f = await fixture(false, settingsOnly);
    await f.host.show();
    await f.invoke(0, "settings");
    expect(f.windows.length).toBeGreaterThan(1);
    for (const window of f.windows)
      expect(window.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
  });
  it("keeps capture bound when a background session notification leaves the selected session unchanged", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    f.host.reconcileSession();
    await expect(f.invoke(0, "recording", { camera: false })).resolves.toBeUndefined();
    f.revokeSession();
    f.host.reconcileSession();
    await expect(
      f.invoke(0, "upload", {
        bytes: new Uint8Array([1, 2, 3]).buffer,
        mimeType: "video/webm",
        durationMs: 1000,
      }),
    ).rejects.toThrow("workspace changed");
    expect(f.fetch.mock.calls.some(([url]) => url.includes("create-recording"))).toBe(false);
    expect([...(await NodeFSP.readFile((await f.spoolFile())!))]).toEqual([1, 2, 3]);
  });
  it("adopts a replacement session object for the same identity and keeps the pending upload", async () => {
    await using f = await fixture();
    f.fetch.mockImplementation(async (url, init) => {
      if (url.includes("/_agent-native/auth/session"))
        return Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" });
      if (url.includes("create-recording")) {
        const body = JSON.parse(String(init?.body)) as { id: string };
        return Response.json({ result: { id: body.id, uploadMode: "buffered" } });
      }
      if (url.includes("/chunk") && new URL(url).searchParams.get("isFinal") === "0")
        return Response.json({
          ok: true,
          finalized: false,
          index: Number(new URL(url).searchParams.get("index")),
          bytes: (init!.body as Uint8Array).byteLength,
        });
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
    f.replaceSession();
    await f.host.reconcileSession();
    const result = (await f.invoke(0, "upload", {
      bytes: new Uint8Array([1, 2, 3, 4]).buffer,
      mimeType: "video/webm",
      durationMs: 1000,
      title: "QA test replacement session",
    })) as { url: string };
    expect(result.url).toContain("/r/");
    expect(f.fetch.mock.calls.some(([url]) => url.includes("create-recording"))).toBe(true);
  });
  it("revokes capture if the replacement session changes authentication while its identity is checked", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    let release!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const nextCookies = new NodeEvents.EventEmitter();
    const next = {
      fetch: vi.fn(() => response),
      cookies: nextCookies,
    } as unknown as Electron.Session;
    f.replaceSession(next);
    const reconciliation = f.host.reconcileSession();
    nextCookies.emit("changed", {}, { httpOnly: true });
    release(Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" }));
    await reconciliation;
    await expect(f.invoke(0, "recording", { camera: false })).rejects.toThrow("workspace changed");
    expect(nextCookies.listenerCount("changed")).toBe(0);
  });
  it("does not adopt an identity response for a session that is no longer selected", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    let release!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const oldCandidate = {
      fetch: vi.fn(() => response),
      cookies: new NodeEvents.EventEmitter(),
    } as unknown as Electron.Session;
    f.replaceSession(oldCandidate);
    const reconciliation = f.host.reconcileSession();
    const selected = {
      fetch: f.fetch,
      cookies: new NodeEvents.EventEmitter(),
    } as unknown as Electron.Session;
    f.replaceSession(selected);
    await f.host.reconcileSession();
    release(Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" }));
    await reconciliation;
    await expect(f.invoke(0, "recording", { camera: false })).rejects.toThrow("workspace changed");
    expect(
      (oldCandidate.cookies as unknown as NodeEvents.EventEmitter).listenerCount("changed"),
    ).toBe(0);
  });
  it("keeps a new capture reconciliation independent of an older unresolved identity check", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    let releaseOld!: (response: Response) => void;
    const oldResponse = new Promise<Response>((resolve) => {
      releaseOld = resolve;
    });
    const oldCandidate = {
      fetch: vi.fn(() => oldResponse),
      cookies: new NodeEvents.EventEmitter(),
    } as unknown as Electron.Session;
    f.replaceSession(oldCandidate);
    const oldCheck = f.host.reconcileSession();
    f.replaceSession({
      fetch: f.fetch,
      cookies: new NodeEvents.EventEmitter(),
    } as unknown as Electron.Session);
    await f.host.reconcileSession();
    await f.invoke(0, "prepare");
    let releaseNew!: (response: Response) => void;
    const newResponse = new Promise<Response>((resolve) => {
      releaseNew = resolve;
    });
    const newFetch = vi.fn(() => newResponse);
    f.replaceSession({
      fetch: newFetch,
      cookies: new NodeEvents.EventEmitter(),
    } as unknown as Electron.Session);
    const newCheck = f.host.reconcileSession();
    releaseOld(Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" }));
    await oldCheck;
    await f.host.reconcileSession();
    expect(newFetch).toHaveBeenCalledOnce();
    releaseNew(Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" }));
    await newCheck;
    await expect(f.invoke(0, "recording", { camera: false })).resolves.toBeUndefined();
  });
  it("cancels an old replacement check when a new recording is prepared", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    let signal: AbortSignal | undefined;
    const cookies = new NodeEvents.EventEmitter();
    const fetch = vi.fn((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });
    f.replaceSession({ fetch, cookies } as unknown as Electron.Session);
    void f.host.reconcileSession();
    f.selectOriginalSession();
    await f.invoke(0, "prepare");
    expect(signal?.aborted).toBe(true);
    expect(cookies.listenerCount("changed")).toBe(0);
  });
  it("cancels an outstanding replacement-session check when the host is disposed", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    let signal: AbortSignal | undefined;
    const cookies = new NodeEvents.EventEmitter();
    const fetch = vi.fn((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });
    f.replaceSession({ fetch, cookies } as unknown as Electron.Session);
    void f.host.reconcileSession();
    expect(cookies.listenerCount("changed")).toBe(1);
    f.host.dispose();
    expect(signal?.aborted).toBe(true);
    expect(cookies.listenerCount("changed")).toBe(0);
  });
  it("rejects an explicit refusal even when the replacement response names the same identity", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    const fetch = vi.fn(async () =>
      Response.json({
        email: "qa@example.invalid",
        userId: "qa-user",
        orgId: "qa-org",
        approvalRequired: true,
      }),
    );
    f.replaceSession({
      fetch,
      cookies: new NodeEvents.EventEmitter(),
    } as unknown as Electron.Session);
    await f.host.reconcileSession();
    await expect(f.invoke(0, "recording", { camera: false })).rejects.toThrow("workspace changed");
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("does not adopt a replacement when the original workspace identity is incomplete", async () => {
    await using f = await fixture();
    f.fetch.mockImplementation(async () => Response.json({ email: "qa@example.invalid" }));
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    f.replaceSession();
    await f.host.reconcileSession();
    await expect(f.invoke(0, "recording", { camera: false })).rejects.toThrow("workspace changed");
  });
  it("still invalidates when the replacement session answers with a different identity", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    f.fetch.mockImplementation(async () =>
      Response.json({ email: "another@example.invalid", userId: "another-user", orgId: "x" }),
    );
    f.replaceSession();
    await f.host.reconcileSession();
    await expect(
      f.invoke(0, "upload", {
        bytes: new Uint8Array([1, 2, 3]).buffer,
        mimeType: "video/webm",
        durationMs: 1000,
      }),
    ).rejects.toThrow("workspace changed");
    expect(f.fetch.mock.calls.some(([url]) => url.includes("create-recording"))).toBe(false);
  });
  it("reserves upload admission before awaiting the fallback popover", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    const input = {
      bytes: new Uint8Array([1, 2, 3]).buffer,
      mimeType: "video/webm",
      durationMs: 1000,
    };
    const first = f.invoke(0, "upload", input).catch(() => undefined);
    await expect(f.invoke(0, "upload", input)).rejects.toThrow("An upload is already running");
    await first;
  });
  it("releases retained transient state after revocation and rejects a stale producer token", async () => {
    await using f = await fixture();
    await f.host.show();
    const prepared = await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    f.host.invalidate();
    await expect(
      f.invoke(0, "upload", {
        bytes: new Uint8Array([1, 2, 3]).buffer,
        mimeType: "video/webm",
        durationMs: 1000,
      }),
    ).rejects.toThrow("workspace changed");
    await expect(f.invoke(0, "pendingCaptureState")).resolves.toEqual({ savedLocally: true });
    await f.invoke(0, "releasePending");
    f.fetch.mockImplementation(async () =>
      Response.json({
        email: "another@example.invalid",
        userId: "another-user",
        orgId: "another-org",
      }),
    );
    await f.invoke(0, "prepare");
    const owner = f.windows[0]!.webContents;
    await expect(
      mocks.handle.mock.calls[0]![1]({ sender: owner, senderFrame: owner.mainFrame }, "upload", {
        captureToken: prepared.captureToken,
        bytes: new Uint8Array([4, 5, 6]).buffer,
        mimeType: "video/webm",
        durationMs: 1000,
      }),
    ).rejects.toThrow("workspace changed");
    await expect(f.invoke(0, "recoveryList")).resolves.toEqual([]);
    expect(f.fetch.mock.calls.some(([url]) => url.includes("create-recording"))).toBe(false);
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
  it("keeps finishing controls when an earlier recording admission finishes loading", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    const loaded = Promise.withResolvers<void>();
    const make = mocks.window.getMockImplementation()!;
    mocks.window.mockImplementationOnce((config) => {
      const window = make(config);
      const load = window.loadFile.getMockImplementation()!;
      window.loadFile.mockImplementation(async (...args: unknown[]) => {
        await load(...args);
        await loaded.promise;
      });
      return window;
    });
    const recording = f.invoke(0, "recording", { camera: false });
    const finishing = f.invoke(0, "finishing", { durationMs: 1000 });
    loaded.resolve();
    await Promise.all([recording, finishing]);
    const controls = f.windows[1]!;
    expect(controls.setPosition).not.toHaveBeenCalled();
    expect(controls.showInactive).toHaveBeenCalledOnce();
    expect((await f.invoke(1, "overlayState")).lifetime).toBe("finishing");
  });
  it.each(["idle", "replacement", "revocation"])(
    "does not finish on stale controls after %s",
    async (change) => {
      await using f = await fixture();
      await f.host.show();
      await f.invoke(0, "prepare");
      const loaded = Promise.withResolvers<void>();
      const make = mocks.window.getMockImplementation()!;
      mocks.window.mockImplementationOnce((config) => {
        const window = make(config);
        const load = window.loadFile.getMockImplementation()!;
        window.loadFile.mockImplementation(async (...args: unknown[]) => {
          await load(...args);
          await loaded.promise;
        });
        return window;
      });
      const recording = f.invoke(0, "recording", { camera: false }).catch(() => {});
      const finishing = f.invoke(0, "finishing", { durationMs: 1000 }).catch(() => {});
      const oldControls = f.windows[1]!;
      if (change === "idle") await f.invoke(0, "idle");
      else if (change === "replacement") {
        oldControls.destroy();
        await f.host.show();
      } else {
        f.host.invalidate();
        await f.invoke(0, "prepare");
        await f.invoke(0, "recording", { camera: false });
      }
      loaded.resolve();
      await Promise.all([recording, finishing]);
      expect(oldControls.setSize).not.toHaveBeenCalled();
      expect(oldControls.showInactive).not.toHaveBeenCalled();
    },
  );
  it("does not let an older loading job erase or close a new recording's controls", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    const loaded = Promise.withResolvers<void>();
    const make = mocks.window.getMockImplementation()!;
    mocks.window.mockImplementationOnce((config) => {
      const window = make(config);
      const load = window.loadFile.getMockImplementation()!;
      window.loadFile.mockImplementation(async (...args: unknown[]) => {
        await load(...args);
        await loaded.promise;
      });
      return window;
    });
    const oldStart = f.invoke(0, "recording", { camera: false });
    const oldResult = oldStart.then(
      () => "resolved",
      () => "rejected",
    );
    f.host.invalidate();
    await f.invoke(0, "discardPending");
    await f.invoke(0, "prepare");
    const newLoaded = Promise.withResolvers<void>();
    mocks.window.mockImplementationOnce((config) => {
      const window = make(config);
      const load = window.loadFile.getMockImplementation()!;
      window.loadFile.mockImplementation(async (...args: unknown[]) => {
        await load(...args);
        await newLoaded.promise;
      });
      return window;
    });
    const newStart = f.invoke(0, "recording", { camera: false });
    loaded.resolve();
    expect(await oldResult).toBe("rejected");
    let shown = false;
    const showing = f.host.show().then(() => {
      shown = true;
    });
    for (let n = 0; n < 6; n++) await Promise.resolve();
    const shownBeforeLoad = shown;
    newLoaded.resolve();
    await Promise.all([newStart, showing]);
    expect(shownBeforeLoad).toBe(false);
    expect(f.windows).toHaveLength(3);
    expect(f.windows[1]!.isDestroyed()).toBe(true);
    expect(f.windows[2]!.isDestroyed()).toBe(false);
    expect((await f.invoke(2, "overlayState")).lifetime).toBe("recording");
    await f.host.show();
    expect(f.windows).toHaveLength(3);
  });
  it("retries a popover document load with a fresh window after failure", async () => {
    await using f = await fixture();
    const make = mocks.window.getMockImplementation()!;
    mocks.window.mockImplementationOnce((config) => {
      const window = make(config);
      window.loadFile.mockRejectedValueOnce(new Error("Document load failed"));
      return window;
    });
    await expect(f.host.show()).rejects.toThrow("Document load failed");
    expect(f.windows[0]!.isDestroyed()).toBe(true);
    await f.host.show();
    expect(f.windows).toHaveLength(2);
    expect(f.windows[0]!.showInactive).not.toHaveBeenCalled();
    expect(f.windows[1]!.loadFile).toHaveBeenCalledOnce();
    expect(f.windows[1]!.showInactive).toHaveBeenCalledOnce();
  });
  it("keeps a replacement popover when the old document load rejects late", async () => {
    await using f = await fixture();
    const loaded = Promise.withResolvers<void>();
    const make = mocks.window.getMockImplementation()!;
    mocks.window.mockImplementationOnce((config) => {
      const window = make(config);
      window.loadFile.mockImplementationOnce(() => loaded.promise);
      return window;
    });
    const oldShow = f.host.show().then(
      () => "resolved",
      () => "rejected",
    );
    f.windows[0]!.webContents.emit("render-process-gone");
    await f.host.show();
    loaded.reject(new Error("Old document load failed"));
    expect(await oldShow).toBe("rejected");
    expect(f.windows).toHaveLength(2);
    expect(f.windows[0]!.isDestroyed()).toBe(true);
    expect(f.windows[1]!.isDestroyed()).toBe(false);
    expect(f.windows[1]!.showInactive).toHaveBeenCalledOnce();
    await f.host.show();
    expect(f.windows).toHaveLength(2);
    expect(f.windows[1]!.showInactive).toHaveBeenCalledTimes(2);
  });
  it("opens a fresh popover after its renderer crashes during document loading", async () => {
    await using f = await fixture();
    const loaded = Promise.withResolvers<void>();
    const make = mocks.window.getMockImplementation()!;
    mocks.window.mockImplementationOnce((config) => {
      const window = make(config);
      const load = window.loadFile.getMockImplementation()!;
      window.loadFile.mockImplementation(async (...args: unknown[]) => {
        await load(...args);
        await loaded.promise;
      });
      return window;
    });
    const oldShow = f.host.show().then(
      () => "resolved",
      () => "rejected",
    );
    f.windows[0]!.webContents.emit("render-process-gone");
    const replacement = f.host.show();
    for (let n = 0; n < 6; n++) await Promise.resolve();
    const countBeforeOldLoad = f.windows.length;
    loaded.resolve();
    await Promise.all([oldShow, replacement]);
    expect(countBeforeOldLoad).toBe(2);
    expect(f.windows[0]!.showInactive).not.toHaveBeenCalled();
    expect(f.windows[1]!.isDestroyed()).toBe(false);
  });
  it.each(["finishing", "disposed"] as const)(
    "does not create a camera bubble after its preference read outlives %s",
    async (boundary) => {
      await using f = await fixture();
      await f.host.show();
      await f.invoke(0, "prepare");
      const reading = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const read = vi.spyOn(NodeFSP, "readFile").mockImplementationOnce(async () => {
        reading.resolve();
        await release.promise;
        return '"small"';
      });
      try {
        const recording = f.invoke(0, "recording", { camera: true }).then(
          () => "resolved",
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
        await reading.promise;
        if (boundary === "finishing") await f.invoke(0, "finishing", { durationMs: 1000 });
        else f.host.dispose();
        release.resolve();
        expect(await recording).toBe("Camera preview is no longer active");
        expect(f.windows).toHaveLength(2);
        if (boundary === "finishing")
          expect((await f.invoke(1, "overlayState")).lifetime).toBe("finishing");
      } finally {
        release.resolve();
        read.mockRestore();
      }
    },
  );
  it("does not attach an old camera preference read to a replacement recording", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const read = vi.spyOn(NodeFSP, "readFile").mockImplementationOnce(async () => {
      reading.resolve();
      await release.promise;
      return '"small"';
    });
    try {
      const recording = f.invoke(0, "recording", { camera: true }).then(
        () => "resolved",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      await reading.promise;
      f.host.invalidate();
      await f.invoke(0, "discardPending");
      await f.invoke(0, "prepare");
      const replacement = f.invoke(0, "recording", { camera: true }).then(
        () => "resolved",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      release.resolve();
      expect(await recording).toBe("Camera preview is no longer active");
      expect(await replacement).toBe("resolved");
      expect(f.windows).toHaveLength(4);
      expect(f.windows[3]!.isDestroyed()).toBe(false);
      expect(f.windows[3]!.showInactive).toHaveBeenCalledOnce();
      expect((await f.invoke(2, "overlayState")).lifetime).toBe("recording");
    } finally {
      release.resolve();
      read.mockRestore();
    }
  });
  it("does not show a camera bubble that finishes loading after recording finishes", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    const loaded = Promise.withResolvers<void>();
    const created = Promise.withResolvers<void>();
    const make = mocks.window.getMockImplementation()!;
    mocks.window.mockImplementation((config) => {
      const window = make(config);
      if (config.width === 216) {
        const load = window.loadFile.getMockImplementation()!;
        window.loadFile.mockImplementation(async (...args: unknown[]) => {
          await load(...args);
          created.resolve();
          await loaded.promise;
        });
      }
      return window;
    });
    const recording = f.invoke(0, "recording", { camera: true });
    await created.promise;
    const bubble = f.windows[2]!;
    await f.invoke(0, "finishing", { durationMs: 1000 });
    loaded.resolve();
    await recording;
    expect(bubble.isDestroyed()).toBe(true);
    expect(bubble.setPosition).not.toHaveBeenCalled();
    expect(bubble.showInactive).not.toHaveBeenCalled();
    expect((await f.invoke(1, "overlayState")).lifetime).toBe("finishing");
  });
  it("does not finish setup on replaced controls within the same capture epoch", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    const loaded = Promise.withResolvers<void>();
    const make = mocks.window.getMockImplementation()!;
    mocks.window.mockImplementationOnce((config) => {
      const window = make(config);
      const load = window.loadFile.getMockImplementation()!;
      window.loadFile.mockImplementation(async (...args: unknown[]) => {
        await load(...args);
        await loaded.promise;
      });
      return window;
    });
    const recording = f.invoke(0, "recording", { camera: false });
    const oldControls = f.windows[1]!;
    oldControls.destroy();
    await f.host.show();
    loaded.resolve();
    await recording;
    expect(oldControls.setPosition).not.toHaveBeenCalled();
    expect(oldControls.showInactive).not.toHaveBeenCalled();
    expect(f.windows[2]!.isDestroyed()).toBe(false);
    expect((await f.invoke(2, "overlayState")).lifetime).toBe("recording");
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
  it.each([false, true])("reports upload settlement in the lifetime (failure=%s)", async (fail) => {
    await using f = await fixture();
    const admitted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    f.fetch.mockImplementation(async (url, init) => {
      if (url.includes("/_agent-native/auth/session"))
        return Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" });
      if (url.includes("create-recording")) {
        admitted.resolve();
        await release.promise;
        if (fail) return Response.json({});
        const body = JSON.parse(String(init?.body)) as { id: string };
        return Response.json({ result: { id: body.id, uploadMode: "buffered" } });
      }
      if (url.includes("/chunk") && new URL(url).searchParams.get("isFinal") === "0")
        return Response.json({
          ok: true,
          finalized: false,
          index: Number(new URL(url).searchParams.get("index")),
          bytes: (init!.body as Uint8Array).byteLength,
        });
      if (url.includes("/chunk"))
        return Response.json({
          ok: true,
          finalized: true,
          status: "ready",
          sourceSizeBytes: 4,
          durationMs: 1000,
        });
      throw new Error("Unexpected fixture request");
    });
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await f.invoke(0, "finishing", { durationMs: 1000 });
    const pending = f
      .invoke(0, "upload", {
        bytes: new Uint8Array([1, 2, 3, 4]).buffer,
        mimeType: "video/webm",
        durationMs: 1000,
      })
      .then(
        () => "complete",
        () => "failed",
      );
    await admitted.promise;
    const uploading = await f.invoke(1, "overlayState");
    release.resolve();
    const settled = await pending;
    expect(uploading.lifetime).toBe("uploading");
    expect((await f.invoke(1, "overlayState")).lifetime).toBe(settled);
    expect(settled).toBe(fail ? "failed" : "complete");
  });
  it("keeps a retained failed lifetime through refused prepare and a verification retry", async () => {
    await using f = await fixture();
    let recordingId = "";
    const checking = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    f.fetch.mockImplementation(async (url, init) => {
      if (url.includes("/_agent-native/auth/session"))
        return Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" });
      if (url.includes("create-recording")) {
        recordingId = (JSON.parse(String(init?.body)) as { id: string }).id;
        return Response.json({ result: { id: recordingId, uploadMode: "buffered" } });
      }
      if (url.includes("/status")) {
        checking.resolve();
        await release.promise;
        return Response.json({
          recording: { id: recordingId, status: "ready", sourceSizeBytes: 4, durationMs: 1000 },
        });
      }
      if (url.includes("/chunk") && new URL(url).searchParams.get("isFinal") === "0")
        return Response.json({
          ok: true,
          finalized: false,
          index: Number(new URL(url).searchParams.get("index")),
          bytes: (init!.body as Uint8Array).byteLength,
        });
      if (url.includes("/chunk"))
        return Response.json({
          ok: true,
          finalized: false,
          verificationPending: true,
          status: "processing",
          sourceSizeBytes: 4,
          durationMs: 10_000,
        });
      throw new Error("Unexpected fixture request");
    });
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await f.invoke(0, "finishing", { durationMs: 1000 });
    const payload = {
      bytes: new Uint8Array([1, 2, 3, 4]).buffer,
      mimeType: "video/webm",
      durationMs: 1000,
    };
    await expect(f.invoke(0, "upload", payload)).rejects.toThrow(
      "The uploaded duration did not match the local recording",
    );
    expect((await f.invoke(1, "overlayState")).lifetime).toBe("failed");
    await expect(f.invoke(0, "prepare")).rejects.toThrow("Finish or discard");
    const retained = (await f.invoke(1, "overlayState")).lifetime;
    const retry = f.invoke(0, "upload", payload);
    await checking.promise;
    const uploading = (await f.invoke(1, "overlayState")).lifetime;
    release.resolve();
    await retry;
    expect(retained).toBe("failed");
    expect(uploading).toBe("uploading");
    expect((await f.invoke(1, "overlayState")).lifetime).toBe("complete");
    expect(f.fetch.mock.calls.filter(([url]) => url.includes("create-recording"))).toHaveLength(1);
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
      if (url.includes("/chunk") && new URL(url).searchParams.get("isFinal") === "0")
        return Response.json({
          ok: true,
          finalized: false,
          index: Number(new URL(url).searchParams.get("index")),
          bytes: (init!.body as Uint8Array).byteLength,
        });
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
    // Source app.tsx:3814-3816 auto-copies the share link after a successful upload, so the
    // clipboard already holds the URL before the user asks for it explicitly.
    expect(f.clipboard).toHaveBeenCalledExactlyOnceWith(result.url);
    f.clipboard.mockClear();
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
      if (url.includes("/chunk") && new URL(url).searchParams.get("isFinal") === "0")
        return Response.json({
          ok: true,
          finalized: false,
          index: Number(new URL(url).searchParams.get("index")),
          bytes: (init!.body as Uint8Array).byteLength,
        });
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
    // The upload auto-copies the link (source app.tsx:3814-3816); count that, then isolate the
    // explicit copy so each assertion still means "one copy per completed upload".
    expect(f.clipboard).toHaveBeenCalledOnce();
    f.clipboard.mockClear();
    await f.invoke(0, "copyLink");
    expect(f.clipboard).toHaveBeenCalledOnce();
    await f.invoke(0, "discardPending");
    await expect(f.invoke(0, "copyLink")).rejects.toThrow("No completed recording");
    expect(f.clipboard).toHaveBeenCalledOnce();
    await f.invoke(0, "prepare");
    await f.invoke(0, "upload", { bytes, mimeType: "video/webm", durationMs: 1000 });
    await f.invoke(0, "prepare");
    await expect(f.invoke(0, "copyLink")).rejects.toThrow("No completed recording");
    expect(f.clipboard).toHaveBeenCalledTimes(2);
  });

  it("rejects untrusted, non-recorder and injected local save requests before any dialog", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await expect(f.invoke(1, "saveLocal")).rejects.toThrow("unavailable");
    await f.invoke(0, "idle");
    const source = await stoppedUpload(f);
    expect(source).toBeDefined();
    await expect(f.invoke(0, "saveLocal", { path: "/tmp/private.webm" })).rejects.toThrow(
      "Invalid recorder operation",
    );
    await expect(f.invoke(0, "saveLocal", "Recording.webm")).rejects.toThrow(
      "Invalid recorder operation",
    );
    const handler = mocks.handle.mock.calls[0]![1];
    await expect(
      handler(
        { sender: { mainFrame: {}, getURL: () => "https://example.invalid" } },
        "saveLocal",
        undefined,
      ),
    ).rejects.toThrow("Untrusted");
    expect(mocks.dialog).not.toHaveBeenCalled();
  });

  it("refuses local save without a current spooled capture", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await expect(f.invoke(0, "saveLocal")).rejects.toThrow("copy unavailable");
    await f.invoke(0, "discardPending");
    await expect(f.invoke(0, "saveLocal")).rejects.toThrow("copy unavailable");
    expect(mocks.dialog).not.toHaveBeenCalled();
  });

  it("copies exact spool bytes to the chosen destination and keeps the retained spool", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = await stoppedUpload(f);
    expect(source).toBeDefined();
    const destination = NodePath.join(f.dir, "saved-copy.webm");
    mocks.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination });
    const result = await f.invoke(0, "saveLocal");
    expect(result).toEqual({ status: "saved" });
    expect(mocks.dialog).toHaveBeenCalledOnce();
    const options = mocks.dialog.mock.calls[0]![1] as { defaultPath?: string };
    expect(options.defaultPath).toBe("Recording.webm");
    expect([...(await NodeFSP.readFile(destination))]).toEqual([9, 8, 7, 6, 5]);
    expect([...(await NodeFSP.readFile(source!))]).toEqual([9, 8, 7, 6, 5]);
  });

  // Source clips-local-export: a MediaRecorder webm has no Duration, so the saved copy gets one written into it
  // while the retained spool stays byte-identical. Both hex strings are the reference implementation's own bytes
  // for this fixture (see WebmDuration.test.ts).
  it("writes the recording's duration into the saved copy and leaves the spool alone", async () => {
    await using f = await fixture();
    await f.host.show();
    const inputHex =
      "1a45dfa3884286810142f78101185380679e1549a966922ad7b1830f42404d808878313030303030301f43b67582434c";
    // The spool upload below reports 1000 ms, so this is the reference implementation's bytes for 1000 ms.
    const expectedHex =
      "1a45dfa3884286810142f78101185380679e1549a9669d2ad7b1830f42404d80887831303030303030448988408f4000000000001f43b67582434c";
    const source = await stoppedUpload(
      f,
      Uint8Array.from(inputHex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16)).buffer,
    );
    expect(source).toBeDefined();
    const destination = NodePath.join(f.dir, "patched-copy.webm");
    mocks.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination });
    await expect(f.invoke(0, "saveLocal")).resolves.toEqual({ status: "saved" });
    const saved = await NodeFSP.readFile(destination);
    expect(saved.toString("hex")).toBe(expectedHex);
    expect((await NodeFSP.readFile(source!)).toString("hex")).toBe(inputHex);
  });

  it("returns cancelled for a cancelled dialog without touching the spool", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = await stoppedUpload(f);
    expect(source).toBeDefined();
    mocks.dialog.mockResolvedValueOnce({ canceled: true, filePath: undefined });
    await expect(f.invoke(0, "saveLocal")).resolves.toEqual({ status: "cancelled" });
    expect([...(await NodeFSP.readFile(source!))]).toEqual([9, 8, 7, 6, 5]);
  });

  it("refuses a planted symlink at the spool path without following it", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = await stoppedUpload(f);
    expect(source).toBeDefined();
    const decoy = NodePath.join(f.dir, "decoy.webm");
    await NodeFSP.writeFile(decoy, new Uint8Array([1, 1, 1]));
    await NodeFSP.rm(source!);
    await NodeFSP.symlink(decoy, source!);
    const destination = NodePath.join(f.dir, "linked.webm");
    mocks.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination });
    await expect(f.invoke(0, "saveLocal")).rejects.toThrow("copy unavailable");
    await expect(NodeFSP.stat(destination)).rejects.toThrow();
    expect([...(await NodeFSP.readFile(decoy))]).toEqual([1, 1, 1]);
  });

  it("refuses an existing destination and preserves both the spool and destination", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = await stoppedUpload(f);
    expect(source).toBeDefined();
    const destination = NodePath.join(f.dir, "existing.webm");
    await NodeFSP.writeFile(destination, new Uint8Array([4, 4, 4]));
    mocks.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination });
    await expect(f.invoke(0, "saveLocal")).rejects.toThrow("Could not save a local copy");
    expect([...(await NodeFSP.readFile(destination))]).toEqual([4, 4, 4]);
    expect([...(await NodeFSP.readFile(source!))]).toEqual([9, 8, 7, 6, 5]);
  });

  it("fences a revoked workspace during the pending dialog before copying", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = await stoppedUpload(f);
    expect(source).toBeDefined();
    const pending = Promise.withResolvers<{ canceled: boolean; filePath?: string }>();
    mocks.dialog.mockReturnValueOnce(pending.promise);
    const saving = f.invoke(0, "saveLocal");
    f.host.invalidate();
    const destination = NodePath.join(f.dir, "revoked.webm");
    pending.resolve({ canceled: false, filePath: destination });
    await expect(saving).rejects.toThrow("workspace changed");
    await expect(NodeFSP.stat(destination)).rejects.toThrow();
    expect([...(await NodeFSP.readFile(source!))]).toEqual([9, 8, 7, 6, 5]);
  });

  it("fences a concurrent local save while one dialog is pending", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = await stoppedUpload(f);
    expect(source).toBeDefined();
    const pending = Promise.withResolvers<{ canceled: boolean; filePath?: string }>();
    mocks.dialog.mockReturnValueOnce(pending.promise);
    const first = f.invoke(0, "saveLocal");
    await expect(f.invoke(0, "saveLocal")).rejects.toThrow("already running");
    const destination = NodePath.join(f.dir, "one.webm");
    pending.resolve({ canceled: false, filePath: destination });
    await expect(first).resolves.toEqual({ status: "saved" });
    expect(mocks.dialog).toHaveBeenCalledOnce();
    expect([...(await NodeFSP.readFile(destination))]).toEqual([9, 8, 7, 6, 5]);
  });

  it("surfaces a failed copy without deleting the spool", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = await stoppedUpload(f);
    expect(source).toBeDefined();
    const destination = NodePath.join(f.dir, "a-directory");
    await NodeFSP.mkdir(destination);
    mocks.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination });
    await expect(f.invoke(0, "saveLocal")).rejects.toThrow("Could not save a local copy");
    expect([...(await NodeFSP.readFile(source!))]).toEqual([9, 8, 7, 6, 5]);
  });
  it("copies from the opened spool handle if its path is replaced before export", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = (await stoppedUpload(f))!;
    const retained = source + ".retained";
    const decoy = NodePath.join(f.dir, "different-recording.webm");
    await NodeFSP.writeFile(decoy, new Uint8Array([1, 1, 1]));
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(NodeFSP.open).mockImplementationOnce(async (...args) => {
      const handle = await actual.open(...args);
      await NodeFSP.rename(source, retained);
      await NodeFSP.symlink(decoy, source);
      return handle;
    });
    const destination = NodePath.join(f.dir, "bound-copy.webm");
    mocks.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination });
    await expect(f.invoke(0, "saveLocal")).resolves.toEqual({ status: "saved" });
    expect([...(await NodeFSP.readFile(destination))]).toEqual([9, 8, 7, 6, 5]);
    expect([...(await NodeFSP.readFile(retained))]).toEqual([9, 8, 7, 6, 5]);
    expect([...(await NodeFSP.readFile(decoy))]).toEqual([1, 1, 1]);
  });

  it("rejects revocation after the source opens before creating the destination", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = (await stoppedUpload(f))!;
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(NodeFSP.open).mockImplementationOnce(async (...args) => {
      const handle = await actual.open(...args);
      f.host.invalidate();
      return handle;
    });
    const destination = NodePath.join(f.dir, "revoked-after-open.webm");
    mocks.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination });
    await expect(f.invoke(0, "saveLocal")).rejects.toThrow("workspace changed");
    await expect(NodeFSP.stat(destination)).rejects.toThrow();
    expect([...(await NodeFSP.readFile(source))]).toEqual([9, 8, 7, 6, 5]);
  });

  it("does not confirm a saved copy when the destination close fails", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = (await stoppedUpload(f))!;
    const destination = NodePath.join(f.dir, "close-failure.webm");
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(NodeFSP.open).mockImplementation(async (...args) => {
      const handle = await actual.open(...args);
      if (String(args[0]).endsWith(".partial")) {
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          throw new Error("QA destination close failure");
        };
      }
      return handle;
    });
    try {
      mocks.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination });
      await expect(f.invoke(0, "saveLocal")).rejects.toThrow("Could not save a local copy");
      expect([...(await NodeFSP.readFile(source))]).toEqual([9, 8, 7, 6, 5]);
    } finally {
      vi.mocked(NodeFSP.open).mockImplementation(actual.open);
    }
  });

  it("rejects a revocation during destination close instead of confirming success", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = (await stoppedUpload(f))!;
    const destination = NodePath.join(f.dir, "revoked-at-close.webm");
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(NodeFSP.open).mockImplementation(async (...args) => {
      const handle = await actual.open(...args);
      if (String(args[0]).endsWith(".partial")) {
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          f.host.invalidate();
        };
      }
      return handle;
    });
    try {
      mocks.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination });
      await expect(f.invoke(0, "saveLocal")).rejects.toThrow("workspace changed");
      expect([...(await NodeFSP.readFile(source))]).toEqual([9, 8, 7, 6, 5]);
      await expect(NodeFSP.stat(destination)).rejects.toThrow();
    } finally {
      vi.mocked(NodeFSP.open).mockImplementation(actual.open);
    }
  });

  it("rejects revocation during final source close instead of confirming success", async () => {
    await using f = await fixture();
    await f.host.show();
    const source = (await stoppedUpload(f))!;
    const destination = NodePath.join(f.dir, "revoked-at-source-close.webm");
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(NodeFSP.open).mockImplementation(async (...args) => {
      const handle = await actual.open(...args);
      if (String(args[0]) === source) {
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          f.host.invalidate();
        };
      }
      return handle;
    });
    try {
      mocks.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination });
      await expect(f.invoke(0, "saveLocal")).rejects.toThrow("workspace changed");
      expect([...(await NodeFSP.readFile(source))]).toEqual([9, 8, 7, 6, 5]);
      expect([...(await NodeFSP.readFile(destination))]).toEqual([9, 8, 7, 6, 5]);
    } finally {
      vi.mocked(NodeFSP.open).mockImplementation(actual.open);
    }
  });
  it("carries the server's sentence when a settings operation is refused", async () => {
    const readSnapshot = vi.fn(async () => {
      throw new SettingsError("refused", "Incorrect password. Try again.");
    });
    await using f = await fixture(false, {
      services: { readSnapshot } as unknown as import("./SettingsServices.ts").SettingsServices,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
      accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
    });
    await f.host.show();
    await f.invoke(0, "settings");
    // Source app.tsx:6224 surfaces the server's own text for a rejected sign-in; the host's
    // failure result must carry it through to the renderer.
    await expect(f.invoke(1, "settings", { operation: "snapshot" })).resolves.toEqual({
      ok: false,
      code: "refused",
      message: "Incorrect password. Try again.",
    });
  });

  // Source lib/recording-start.ts `buildCreateRecordingRequestBody`: the create request carries where the title came
  // from, the app and the window, so the library can attribute a clip. The session-expiry test above proves the
  // upload path; this one asserts the body fields themselves.
  it("sends the title's context with the create-recording request", async () => {
    await using f = await fixture();
    let body: Record<string, unknown> | undefined;
    f.fetch.mockImplementation(async (url, init) => {
      if (url.includes("/_agent-native/auth/session"))
        return Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" });
      if (url.includes("create-recording")) {
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({ result: { id: body.id, uploadMode: "buffered" } });
      }
      if (url.includes("/chunk") && new URL(url).searchParams.get("isFinal") === "0")
        return Response.json({
          ok: true,
          finalized: false,
          index: Number(new URL(url).searchParams.get("index")),
          bytes: (init!.body as Uint8Array).byteLength,
        });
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
    f.replaceSession();
    await f.host.reconcileSession();
    await f.invoke(0, "upload", {
      bytes: new Uint8Array([1, 2, 3, 4]).buffer,
      mimeType: "video/webm",
      durationMs: 1000,
      title: "Figma - Design file - 8 November 2026",
      titleSource: "context",
      sourceAppName: "Figma",
      sourceWindowTitle: "Design window",
    });
    expect(body).toMatchObject({
      title: "Figma - Design file - 8 November 2026",
      titleSource: "context",
      sourceAppName: "Figma",
      sourceWindowTitle: "Design window",
    });
  });

  // Source lib/recording-title.ts: the recorder names a clip after the foreground window and never falls back to
  // guessing; without a context it leaves the page's default title alone (null), which the page then keeps.
  it("suggests a clip title from the foreground window, and null when there is none", async () => {
    await using f = await fixture(false, undefined, undefined, undefined, async () => ({
      appName: "Figma",
      windowTitle: "Design file",
    }));
    await f.host.show();
    const suggested = await f.invoke(0, "suggestedTitle", {
      mode: "screen",
      source: "full-screen",
    });
    const title = suggested as {
      title: string;
      titleSource: string;
      sourceAppName: string;
      sourceWindowTitle: string;
    };
    expect(title.title).toMatch(/^Figma - Design file - \d{1,2} [A-Z][a-z]+ \d{4}$/);
    expect(title.titleSource).toBe("context");
    expect(title.sourceAppName).toBe("Figma");
    expect(title.sourceWindowTitle).toBe("Design file");

    await using none = await fixture(false, undefined, undefined, undefined, async () => null);
    await none.host.show();
    await expect(none.invoke(0, "suggestedTitle", {})).resolves.toBeNull();
  });
});

// Source src-tauri/src/tray.rs build_menu_with_meetings: the menu-bar menu's stop row is labelled and enabled from what
// is actually running, and its region-guides check reads the saved config. These are the host answers that menu needs.
describe("clips menu-bar state", () => {
  it("reports a recording as active only while one is running", async () => {
    await using f = await fixture();
    expect(f.host.menuState()).toEqual({ recordingActive: false, meetingActive: false });
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    expect(f.host.menuState()).toEqual({ recordingActive: true, meetingActive: false });
    await f.invoke(0, "idle");
    expect(f.host.menuState()).toEqual({ recordingActive: false, meetingActive: false });
  });

  it("stops a live recording from the menu and does nothing when idle", async () => {
    await using f = await fixture();
    f.host.stopFromMenu();
    // Nothing is open yet, so there is no window to receive a stop; the point is that it does not throw or start one.
    expect(f.windows).toHaveLength(0);
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    f.host.stopFromMenu();
    // The stop goes to the floating controls surface, which owns the stop path for the recorder.
    expect(f.windows[1]!.webContents.send).toHaveBeenCalledWith("desktop:clips-command", "stop");
  });

  it("reads and toggles the region-guides setting through the feature-config service", async () => {
    const setFeatureConfig = vi.fn(async () => ({}));
    let config: Record<string, unknown> = {
      regionGuides: { enabled: true, alwaysVisible: false, rects: [] },
    };
    await using f = await fixture(false, {
      services: {
        readSignIn: async () => ({ serverHost: "fixture.invalid", serverReachable: true }),
        getFeatureConfig: async () => config,
        setFeatureConfig,
      } as unknown as import("./SettingsServices.ts").SettingsServices,
      openSignIn: async () => {},
      login: { get: () => false, set: () => {} },
      accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
    });
    await expect(f.host.regionGuidesVisible()).resolves.toBe(false);
    config = { regionGuides: { enabled: true, alwaysVisible: true, rects: [{ id: "a" }] } };
    await expect(f.host.regionGuidesVisible()).resolves.toBe(true);
  });
});

// Source src-tauri/src/tray.rs 111-150/421-434: the menu bar learns the live timer from the runtime's own status command,
// and a menu-bar click toggles the popover when nothing is recording.
describe("clips menu-bar live state", () => {
  it("forwards the recording clock and clears it when the recording ends", async () => {
    const statuses: { active: boolean; paused: boolean; elapsedMs: number }[] = [];
    await using f = await fixture(false, undefined, undefined, undefined, undefined, {
      onRecordingStatus: (status) => void statuses.push(status),
    });
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await f.invoke(0, "status", { phase: "recording", elapsedMs: 7000, micLevel: 0 });
    expect(statuses.at(-1)).toEqual({ active: true, paused: false, elapsedMs: 7000 });
    await f.invoke(0, "status", { phase: "paused", elapsedMs: 9000, micLevel: 0 });
    expect(statuses.at(-1)).toEqual({ active: true, paused: true, elapsedMs: 9000 });
    await f.invoke(0, "idle");
    expect(statuses.at(-1)).toEqual({ active: false, paused: false, elapsedMs: 0 });
  });

  // Source lib.rs 188 `reset_tray_recording`: the floating controls window going away drops the menu bar out of its
  // recording state, so a closed or crashed controls surface cannot leave a stale timer in the menu bar.
  it("clears the menu-bar recording state when the controls window goes away", async () => {
    const statuses: { active: boolean; paused: boolean; elapsedMs: number }[] = [];
    await using f = await fixture(false, undefined, undefined, undefined, undefined, {
      onRecordingStatus: (status) => void statuses.push(status),
    });
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    await f.invoke(0, "status", { phase: "recording", elapsedMs: 4000, micLevel: 0 });
    expect(statuses.at(-1)?.active).toBe(true);
    f.windows[1]!.emit("closed");
    expect(statuses.at(-1)).toEqual({ active: false, paused: false, elapsedMs: 0 });
  });

  // Source tray.rs 451-462: when the page stops writing status for 2.5s while a recording is still running, the menu-bar
  // item must not keep ticking. Fake timers make the deadman checkable without sleeping.
  it("clears the menu-bar state when the status writes stop mid-recording", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const statuses: { active: boolean; paused: boolean; elapsedMs: number }[] = [];
      await using f = await fixture(false, undefined, undefined, undefined, undefined, {
        onRecordingStatus: (status) => void statuses.push(status),
      });
      await f.host.show();
      await f.invoke(0, "prepare");
      await f.invoke(0, "recording", { camera: false });
      await f.invoke(0, "status", { phase: "recording", elapsedMs: 1000, micLevel: 0 });
      expect(statuses.at(-1)?.active).toBe(true);
      vi.advanceTimersByTime(4000);
      expect(statuses.at(-1)).toEqual({ active: false, paused: false, elapsedMs: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides a visible popover on toggle and shows it again", async () => {
    await using f = await fixture();
    await f.host.show();
    f.windows[0]!.isVisible.mockReturnValue(true);
    f.host.toggle();
    expect(f.windows[0]!.hide).toHaveBeenCalled();
    f.windows[0]!.isVisible.mockReturnValue(false);
    f.host.toggle();
    expect(f.windows[0]!.showInactive).toHaveBeenCalled();
  });
});

describe("clips popover camera preview and dismiss teardown", () => {
  it("shows the corner camera preview bubble while popover is open, switches devices, and destroys it when turned off", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "cameraPreview", { enabled: true, cameraDeviceId: "cam-a" });
    expect(f.windows).toHaveLength(2);
    const bubble = f.windows[1]!;
    expect(bubble.showInactive).toHaveBeenCalledOnce();
    expect(bubble.setPosition).toHaveBeenCalledOnce();
    await expect(f.invoke(1, "bubble", { operation: "getState" })).resolves.toMatchObject({
      size: "small",
      cameraDeviceId: "cam-a",
    });

    await f.invoke(0, "cameraPreview", { enabled: true, cameraDeviceId: "cam-b" });
    expect(f.windows).toHaveLength(2);
    expect(bubble.webContents.send).toHaveBeenCalledWith(
      "desktop:clips-command",
      JSON.stringify({ cameraDeviceId: "cam-b" }),
    );
    await expect(f.invoke(1, "bubble", { operation: "getState" })).resolves.toMatchObject({
      cameraDeviceId: "cam-b",
    });

    await f.invoke(0, "cameraPreview", { enabled: false });
    expect(bubble.destroy).toHaveBeenCalledOnce();
    expect(bubble.isDestroyed()).toBe(true);
  });

  it.each(["toggle", "close", "blur", "hide"] as const)(
    "destroys the camera preview bubble and stops popover media on idle %s, then reopens cleanly",
    async (dismissal) => {
      await using f = await fixture();
      await f.host.show();
      const popover = f.windows[0]!;
      await f.invoke(0, "cameraPreview", { enabled: true, cameraDeviceId: "cam-a" });
      const firstBubble = f.windows[1]!;
      expect(firstBubble.isDestroyed()).toBe(false);
      popover.webContents.send.mockClear();

      if (dismissal === "toggle") f.host.toggle();
      else if (dismissal === "close") await f.invoke(0, "close");
      else if (dismissal === "blur") popover.emit("blur");
      else popover.emit("hide");

      expect(firstBubble.destroy).toHaveBeenCalledOnce();
      expect(firstBubble.isDestroyed()).toBe(true);
      expect(popover.webContents.send).toHaveBeenCalledWith("desktop:clips-command", "hide");
      if (dismissal !== "hide") expect(popover.hide).toHaveBeenCalledOnce();

      // A late preview request while dismissed must not resurrect a zombie bubble.
      await f.invoke(0, "cameraPreview", { enabled: true, cameraDeviceId: "cam-a" });
      expect(f.windows).toHaveLength(2);

      // Reopening the popover cleanly allows a new camera preview bubble to appear and tear down again.
      popover.isVisible.mockReturnValue(true);
      await f.host.show();
      await f.invoke(0, "cameraPreview", { enabled: true, cameraDeviceId: "cam-b" });
      expect(f.windows).toHaveLength(3);
      const secondBubble = f.windows[2]!;
      expect(secondBubble.isDestroyed()).toBe(false);
      expect(secondBubble.showInactive).toHaveBeenCalledOnce();
      await f.invoke(0, "close");
      expect(secondBubble.destroy).toHaveBeenCalledOnce();
    },
  );

  it("does not show a preview bubble that finishes loading after the popover is dismissed", async () => {
    await using f = await fixture();
    await f.host.show();
    const loaded = Promise.withResolvers<void>();
    const created = Promise.withResolvers<void>();
    const make = mocks.window.getMockImplementation()!;
    mocks.window.mockImplementation((config) => {
      const window = make(config);
      if (config.width === 216) {
        const load = window.loadFile.getMockImplementation()!;
        window.loadFile.mockImplementation(async (...args: unknown[]) => {
          await load(...args);
          created.resolve();
          await loaded.promise;
        });
      }
      return window;
    });
    const opening = f.invoke(0, "cameraPreview", { enabled: true, cameraDeviceId: "cam-a" });
    await created.promise;
    const bubble = f.windows[1]!;
    f.host.toggle();
    loaded.resolve();
    await opening;
    expect(bubble.isDestroyed()).toBe(true);
    expect(bubble.showInactive).not.toHaveBeenCalled();
  });

  it("keeps popover open when focus moves to the preview bubble and dismisses both when bubble blurs away", async () => {
    await using f = await fixture();
    await f.host.show();
    const popover = f.windows[0]!;
    await f.invoke(0, "cameraPreview", { enabled: true, cameraDeviceId: "cam-a" });
    const bubble = f.windows[1]!;
    popover.hide.mockClear();

    bubble.isFocused.mockReturnValue(true);
    popover.emit("blur");
    expect(popover.hide).not.toHaveBeenCalled();
    expect(bubble.isDestroyed()).toBe(false);

    bubble.isFocused.mockReturnValue(false);
    popover.isFocused.mockReturnValue(false);
    bubble.emit("blur");
    expect(popover.hide).toHaveBeenCalledOnce();
    expect(bubble.isDestroyed()).toBe(true);
    expect(popover.webContents.send).toHaveBeenCalledWith("desktop:clips-command", "hide");
  });

  it("preserves the active recording and camera bubble when popover hides, blurs, or closes", async () => {
    await using f = await fixture();
    await f.host.show();
    const popover = f.windows[0]!;
    await f.invoke(0, "cameraPreview", { enabled: true, cameraDeviceId: "cam-a" });
    const bubble = f.windows[1]!;
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: true, cameraDeviceId: "cam-a" });
    // Recording reuses the live preview bubble and hides the popover without tearing down media.
    expect(bubble.isDestroyed()).toBe(false);
    expect(popover.hide).toHaveBeenCalledOnce();
    expect(popover.webContents.send).not.toHaveBeenCalledWith("desktop:clips-command", "hide");

    popover.webContents.send.mockClear();
    popover.emit("blur");
    popover.emit("hide");
    await f.invoke(0, "close");
    expect(bubble.isDestroyed()).toBe(false);
    expect(popover.webContents.send).not.toHaveBeenCalledWith("desktop:clips-command", "hide");
  });

  it("destroys an idle preview bubble when a recording starts without camera", async () => {
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "cameraPreview", { enabled: true, cameraDeviceId: "cam-a" });
    const bubble = f.windows[1]!;
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    expect(bubble.destroy).toHaveBeenCalledOnce();
    expect(bubble.isDestroyed()).toBe(true);
  });

  it("recorder update-hold: idle, prepared, countdown, live, silent 5m/35m, paused, and revoked-before-data", async () => {
    const table = [
      { state: "idle", holds: false, endsBy: "none" },
      { state: "prepared", holds: false, endsBy: "none" },
      { state: "countdown", holds: false, endsBy: "no recorded data yet" },
      { state: "recording", holds: true, endsBy: "stop, 5m silence, or popover gone" },
      { state: "recording-5s-gap", holds: true, endsBy: "menu-bar 2.5s timer only" },
      { state: "recording-5m-silent", holds: true, endsBy: "30m in-memory hold starts at 5m" },
      { state: "recording-35m-silent", holds: false, endsBy: "5m silence + 30m cap" },
      { state: "paused", holds: true, endsBy: "stop, 5m silence, or popover gone" },
      { state: "revoked-before-data", holds: false, endsBy: "invalidate -> idle" },
    ] as const;

    const baseTime = 1_700_000_000_000;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(baseTime);
    const observed = new Map<string, boolean>();
    try {
      const statuses: Array<{ active: boolean; paused: boolean; elapsedMs: number }> = [];
      await using f = await fixture(false, undefined, undefined, undefined, undefined, {
        onRecordingStatus: (status) => void statuses.push(status),
      });
      await f.host.show();
      observed.set("idle", localModWorkActive());

      await f.invoke(0, "prepare");
      observed.set("prepared", localModWorkActive());
      const countdown = f.invoke(0, "countdown");
      observed.set("countdown", localModWorkActive());
      await f.invoke(0, "control", { action: "cancel-countdown" });
      await countdown;

      await f.invoke(0, "prepare");
      await f.invoke(0, "recording", { camera: false });
      await f.invoke(0, "status", { phase: "recording", elapsedMs: 500, micLevel: 0 });
      observed.set("recording", localModWorkActive());

      vi.advanceTimersByTime(5_000);
      expect(statuses.at(-1)).toEqual({ active: false, paused: false, elapsedMs: 0 });
      observed.set("recording-5s-gap", localModWorkActive());

      // Silent page for 5 minutes drops live status and starts the 30-minute in-memory hold.
      vi.setSystemTime(baseTime + 5 * 60_000 + 5_000);
      observed.set("recording-5m-silent", localModWorkActive());
      vi.setSystemTime(baseTime + 35 * 60_000 + 5_000);
      observed.set("recording-35m-silent", localModWorkActive());

      // Heartbeat resumes live status for paused state.
      await f.invoke(0, "status", { phase: "paused", elapsedMs: 6000, micLevel: 0 });
      observed.set("paused", localModWorkActive());

      // Session revoked during recording before any video data arrives clears immediately.
      f.host.invalidate();
      observed.set("revoked-before-data", localModWorkActive());

      for (const row of table) {
        expect(observed.get(row.state), `${row.state} (${row.endsBy})`).toBe(row.holds);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("recorder update-hold: captureEnded starts the 30-minute hold immediately even if disk writes hang", async () => {
    const table = [
      { state: "capture-ended-write-hung", holds: true, endsBy: "30m cap even if write hangs" },
      { state: "capture-ended-after-30m", holds: false, endsBy: "30m cap" },
    ] as const;

    const baseTime = 1_700_000_000_000;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(baseTime);
    const observed = new Map<string, boolean>();
    try {
      await using f = await fixture();
      await f.host.show();
      await f.invoke(0, "prepare");
      await f.invoke(0, "recording", { camera: false });
      await f.invoke(0, "captureEnded");
      observed.set("capture-ended-write-hung", localModWorkActive());

      vi.setSystemTime(baseTime + 31 * 60_000);
      observed.set("capture-ended-after-30m", localModWorkActive());

      for (const row of table) {
        expect(observed.get(row.state), `${row.state} (${row.endsBy})`).toBe(row.holds);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("recorder update-hold: finishing, upload/failed after spool, and Save Recording dialog", async () => {
    const table = [
      { state: "finishing-unspooled", holds: true, endsBy: "spooled, discard, crash, or 30m" },
      { state: "upload-after-spool", holds: false, endsBy: "spooled to disk" },
      { state: "failed-after-spool", holds: false, endsBy: "spooled to disk" },
      { state: "save-local", holds: true, endsBy: "Save dialog closes" },
      { state: "save-local-closed", holds: false, endsBy: "Save dialog closed" },
    ] as const;

    const observed = new Map<string, boolean>();
    const uploadAdmitted = Promise.withResolvers<void>();
    const releaseUpload = Promise.withResolvers<void>();
    try {
      await using f = await fixture();
      f.fetch.mockImplementation(async (url, init) => {
        if (url.includes("/_agent-native/auth/session"))
          return Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" });
        if (url.includes("create-recording")) {
          const body = JSON.parse(String(init?.body)) as { id: string };
          return Response.json({ result: { id: body.id, uploadMode: "buffered" } });
        }
        if (url.includes("/chunk")) {
          uploadAdmitted.resolve();
          await releaseUpload.promise;
          return new Response(null, { status: 503 });
        }
        throw new Error(`Unexpected fetch ${url}`);
      });

      await f.host.show();
      await f.invoke(0, "prepare");
      await f.invoke(0, "recording", { camera: false });
      await f.invoke(0, "finishing", { durationMs: 1000 });
      observed.set("finishing-unspooled", localModWorkActive());

      const uploading = f
        .invoke(0, "upload", {
          bytes: new Uint8Array([1, 2, 3, 4]).buffer,
          mimeType: "video/webm",
          durationMs: 1000,
        })
        .catch(() => "failed");
      await uploadAdmitted.promise;
      observed.set("upload-after-spool", localModWorkActive());
      releaseUpload.resolve();
      await uploading;
      observed.set("failed-after-spool", localModWorkActive());

      const dialogOpened = Promise.withResolvers<void>();
      const savePrompt = Promise.withResolvers<{ canceled: boolean }>();
      mocks.dialog.mockImplementationOnce(() => {
        dialogOpened.resolve();
        return savePrompt.promise;
      });
      const saving = f.invoke(0, "saveLocal");
      await dialogOpened.promise;
      observed.set("save-local", localModWorkActive());
      savePrompt.resolve({ canceled: true });
      await saving;
      observed.set("save-local-closed", localModWorkActive());

      for (const row of table) {
        expect(observed.get(row.state), `${row.state} (${row.endsBy})`).toBe(row.holds);
      }
    } finally {
      releaseUpload.resolve();
    }
  });

  it("recorder update-hold: restore interrupted by workspace switch does not hold", async () => {
    const restoreAdmitted = Promise.withResolvers<void>();
    const releaseRestore = Promise.withResolvers<void>();
    let restorePhase = false;
    try {
      await using f = await fixture();
      f.fetch.mockImplementation(async (url, init) => {
        if (url.includes("/_agent-native/auth/session"))
          return Response.json({ email: "qa@example.invalid", userId: "qa-user", orgId: "qa-org" });
        if (restorePhase) {
          restoreAdmitted.resolve();
          await releaseRestore.promise;
          return new Response(null, { status: 503 });
        }
        if (url.includes("create-recording")) {
          const body = JSON.parse(String(init?.body)) as { id: string };
          return Response.json({ result: { id: body.id, uploadMode: "buffered" } });
        }
        if (url.includes("/chunk")) return new Response(null, { status: 503 });
        throw new Error(`Unexpected fetch ${url}`);
      });

      await f.host.show();
      await f.invoke(0, "prepare");
      await f.invoke(0, "recording", { camera: false });
      await f.invoke(0, "finishing", { durationMs: 1000 });
      await f
        .invoke(0, "upload", {
          bytes: new Uint8Array([1, 2, 3, 4]).buffer,
          mimeType: "video/webm",
          durationMs: 1000,
        })
        .catch(() => "failed");

      const saved = (await f.invoke(0, "recoveryList")) as Array<{ id: string }>;
      restorePhase = true;
      const restoring = f.invoke(0, "recoveryRestore", { id: saved[0]!.id }).catch(() => "aborted");
      await restoreAdmitted.promise;
      f.host.invalidate();
      releaseRestore.resolve();
      await restoring;
      expect(localModWorkActive(), "restore-then-switch (already on disk)").toBe(false);
    } finally {
      releaseRestore.resolve();
    }
  });

  it("recorder update-hold: failed in-memory recording holds <30m and flush writes atomically via temp file", async () => {
    const table = [
      { state: "failed-in-memory", holds: true, endsBy: "30m cap, flush, discard, or crash" },
      { state: "failed-in-memory-after-30m", holds: false, endsBy: "30m cap" },
    ] as const;

    const baseTime = 1_700_000_000_000;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(baseTime);
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const observed = new Map<string, boolean>();
    let openFailureMode: "none" | "enospc" | "mid-write" = "none";

    try {
      await using f = await fixture();
      await f.host.show();
      const prepared = (await f.invoke(0, "prepare")) as { captureToken: string };
      const inMemoryId = prepared.captureToken;
      await f.invoke(0, "recording", { camera: false });
      await f.invoke(0, "finishing", { durationMs: 2000 });

      vi.mocked(NodeFSP.open).mockImplementation(async (...args) => {
        const path = String(args[0]);
        if (path.includes("clips-recorder")) {
          if (openFailureMode === "enospc") {
            throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
          }
          if (openFailureMode === "mid-write" && path.endsWith(".tmp")) {
            const handle = await fs.open(...args);
            const origWrite = handle.writeFile.bind(handle);
            handle.writeFile = async (data) => {
              await origWrite(data);
              throw new Error("simulated mid-write interruption");
            };
            return handle;
          }
        }
        return fs.open(...args);
      });

      openFailureMode = "enospc";
      await expect(
        f.invoke(0, "upload", {
          bytes: new Uint8Array([5, 6, 7, 8]).buffer,
          mimeType: "video/webm",
          durationMs: 2000,
        }),
      ).rejects.toThrow("no space left");
      observed.set("failed-in-memory", localModWorkActive());

      // Mid-write failure leaves no partial .webm or stray .tmp file behind.
      openFailureMode = "mid-write";
      await f.host.flushUnpersistedForQuit();
      expect(f.onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("Could not persist") }),
      );
      const spoolDir = NodePath.join(f.dir, "clips-recorder");
      await expect(NodeFSP.stat(NodePath.join(spoolDir, `${inMemoryId}.webm`))).rejects.toThrow();
      expect((await NodeFSP.readdir(spoolDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);

      vi.setSystemTime(baseTime + 31 * 60_000);
      observed.set("failed-in-memory-after-30m", localModWorkActive());

      // Flush succeeds cleanly via temp file -> rename once disk space returns.
      openFailureMode = "none";
      await f.host.flushUnpersistedForQuit();
      await expect(f.invoke(0, "pendingCaptureState")).resolves.toEqual({ savedLocally: true });
      expect([...(await NodeFSP.readFile(NodePath.join(spoolDir, `${inMemoryId}.webm`)))]).toEqual([
        5, 6, 7, 8,
      ]);

      for (const row of table) {
        expect(observed.get(row.state), `${row.state} (${row.endsBy})`).toBe(row.holds);
      }
    } finally {
      openFailureMode = "none";
      vi.mocked(NodeFSP.open).mockImplementation(fs.open);
      vi.useRealTimers();
    }
  });

  it("recorder update-hold: flushUnpersistedForQuit times out a hung write after 10s without leaving a partial file", async () => {
    const baseTime = 1_700_000_000_000;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(baseTime);
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const hungOpenEntered = Promise.withResolvers<void>();
    const releaseHungFlush = Promise.withResolvers<void>();
    let openFailureMode: "none" | "enospc" | "hang" = "none";

    try {
      await using f = await fixture();
      await f.host.show();
      const prepared = (await f.invoke(0, "prepare")) as { captureToken: string };
      const inMemoryId = prepared.captureToken;
      await f.invoke(0, "recording", { camera: false });
      await f.invoke(0, "finishing", { durationMs: 2000 });

      vi.mocked(NodeFSP.open).mockImplementation(async (...args) => {
        const path = String(args[0]);
        if (path.includes("clips-recorder")) {
          if (openFailureMode === "enospc") {
            throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
          }
          if (openFailureMode === "hang" && path.endsWith(".tmp")) {
            hungOpenEntered.resolve();
            await releaseHungFlush.promise;
            throw new Error("hung write cancelled");
          }
        }
        return fs.open(...args);
      });

      openFailureMode = "enospc";
      await expect(
        f.invoke(0, "upload", {
          bytes: new Uint8Array([5, 6, 7, 8]).buffer,
          mimeType: "video/webm",
          durationMs: 2000,
        }),
      ).rejects.toThrow("no space left");

      openFailureMode = "hang";
      const hungFlush = f.host.flushUnpersistedForQuit();
      await hungOpenEntered.promise;
      await vi.advanceTimersByTimeAsync(10_500);
      await hungFlush;
      expect(f.onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("Timed out") }),
      );
      const spoolDir = NodePath.join(f.dir, "clips-recorder");
      await expect(NodeFSP.stat(NodePath.join(spoolDir, `${inMemoryId}.webm`))).rejects.toThrow();
    } finally {
      openFailureMode = "none";
      hungOpenEntered.resolve();
      releaseHungFlush.resolve();
      vi.mocked(NodeFSP.open).mockImplementation(fs.open);
      vi.useRealTimers();
    }
  });

  it("recorder update-hold: popover crash and host dispose end live holds immediately", async () => {
    const table = [
      { state: "popover-crashed", holds: false, endsBy: "render-process-gone" },
      { state: "disposed", holds: false, endsBy: "dispose" },
    ] as const;

    const observed = new Map<string, boolean>();
    await using f = await fixture();
    await f.host.show();
    await f.invoke(0, "prepare");
    await f.invoke(0, "recording", { camera: false });
    f.windows[0]!.webContents.emit("render-process-gone");
    observed.set("popover-crashed", localModWorkActive());

    await f.host.show();
    const idx = f.windows.length - 1;
    await f.invoke(idx, "prepare");
    await f.invoke(idx, "recording", { camera: false });
    f.host.dispose();
    observed.set("disposed", localModWorkActive());

    for (const row of table) {
      expect(observed.get(row.state), `${row.state} (${row.endsBy})`).toBe(row.holds);
    }
  });
});
