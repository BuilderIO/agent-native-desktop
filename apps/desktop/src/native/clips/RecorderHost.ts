// @effect-diagnostics nodeBuiltinImport:off -- Main owns the local recorder document and private recovery files.
import * as Electron from "electron";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeCrypto from "node:crypto";
import { createRecorderOverlays, normalizedRegion, type OverlayMode } from "./OverlayHost.ts";
import { recorderPermissions, openRecorderPermission } from "./Permissions.ts";
import { recorderHtml } from "./RecorderPage.ts";
import { createClipUpload } from "./Upload.ts";

type Bounds = { x: number; y: number; width: number; height: number };
type Mode = "popover" | "controls" | "bubble" | OverlayMode;
const channel = "desktop:clips-recorder";
const commandChannel = "desktop:clips-command";
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const controlChars = /[\u0000-\u001f\u007f]/;
function normalizeTitle(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("Invalid recording title");
  const title = value.trim();
  if (!title || title.length > 200 || controlChars.test(title))
    throw new Error("Invalid recording title");
  return title;
}

export function recorderPosition(anchor: Bounds, area: Bounds, width = 320, height = 540) {
  return {
    x: Math.round(
      Math.max(
        area.x,
        Math.min(anchor.x + anchor.width / 2 - width / 2, area.x + area.width - width),
      ),
    ),
    y: Math.round(
      Math.max(area.y, Math.min(anchor.y + anchor.height + 6, area.y + area.height - height)),
    ),
  };
}

export async function createRecorderHost(options: {
  stateDir: string;
  platform: string;
  anchor?(): Bounds | undefined;
  preload: string;
  session(): Electron.Session;
  openClip(id: string): void;
  openLibrary?(): void;
  openSettings?(): void;
  registerWindow(window: Electron.BrowserWindow): void;
  onError(error: unknown): void;
}) {
  const dir = NodePath.join(options.stateDir, "clips-recorder");
  await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
  const document = NodePath.join(dir, "recorder.html");
  await NodeFSP.writeFile(
    document,
    recorderHtml({
      script: NodeURL.pathToFileURL(
        NodePath.resolve(NodePath.dirname(options.preload), "../clips-ui/recorder.js"),
      ).href,
      styles: NodeURL.pathToFileURL(
        NodePath.resolve(NodePath.dirname(options.preload), "../clips-ui/recorder.css"),
      ).href,
    }),
    { mode: 0o600 },
  );
  const baseUrl = NodeURL.pathToFileURL(document).href;
  const windows = new Map<Mode, Electron.BrowserWindow>();
  const loading = new Map<Mode, Promise<Electron.BrowserWindow>>();
  const captureSession = Electron.session.fromPartition("clips-recorder");
  const controlShortcuts = new Set<string>();
  let disposed = false;
  let active = false;
  let selected: Electron.DesktopCapturerSource | undefined;
  let selectedAudio = false;
  let ownedSession: Electron.Session | undefined;
  let captureIdentity: string | undefined;
  let captureId: string | undefined;
  let spooled = false;
  let completed: { url: string; epoch: number } | undefined;
  let stopWatching = () => {};
  let uploadEpoch = 0;
  let saving = false;
  let lastStatus = JSON.stringify({ phase: "recording", elapsedMs: 0 });
  const current = () => {
    if (disposed || !ownedSession) return false;
    try {
      return options.session() === ownedSession;
    } catch {
      return false;
    }
  };
  const uploader = createClipUpload({
    session: () => {
      if (!current()) throw new Error("Clips workspace changed; recording kept locally");
      return ownedSession!;
    },
    isCurrent: current,
    expectedIdentity: () => captureIdentity,
    open: options.openClip,
    async save(bytes, metadata) {
      if (!spooled || !captureId) throw new Error("Local recording recovery copy unavailable");
      await NodeFSP.writeFile(
        NodePath.join(dir, `${metadata.id}.json`),
        JSON.stringify({ ...metadata, localFile: `${captureId}.webm`, bytes: bytes.byteLength }),
        {
          mode: 0o600,
        },
      );
    },
  });
  const trusted = (contents: Electron.WebContents) =>
    [...windows.values()].some(
      (window) => !window.isDestroyed() && window.webContents === contents,
    );
  captureSession.setPermissionCheckHandler(
    (contents, permission) =>
      !!contents &&
      trusted(contents) &&
      (permission === "media" || permission === "display-capture"),
  );
  captureSession.setPermissionRequestHandler((contents, permission, callback) =>
    callback(trusted(contents) && (permission === "media" || permission === "display-capture")),
  );
  captureSession.setDisplayMediaRequestHandler((request, callback) => {
    const owner = windows.get("popover");
    if (disposed || !owner || request.frame !== owner.webContents.mainFrame || !selected)
      return callback({});
    callback({
      video: selected,
      ...(selectedAudio && request.audioRequested ? { audio: "loopback" as const } : {}),
    });
  });
  const send = (mode: Mode, command: string) => {
    const window = windows.get(mode);
    if (window && !window.isDestroyed()) window.webContents.send(commandChannel, command);
  };
  function captureDisplay() {
    return (
      Electron.screen
        .getAllDisplays()
        .find((display) => String(display.id) === selected?.display_id) ??
      Electron.screen.getDisplayNearestPoint(Electron.screen.getCursorScreenPoint())
    );
  }
  async function windowFor(mode: Mode, cameraDeviceId?: string) {
    const loadingWindow = loading.get(mode);
    if (loadingWindow) return loadingWindow;
    const existing = windows.get(mode);
    if (existing && !existing.isDestroyed()) return existing;
    const work = (async () => {
      const fullSurface = ["countdown", "region", "guides", "border"].includes(mode);
      const display = captureDisplay();
      const window = new Electron.BrowserWindow({
        width: fullSurface
          ? display.bounds.width
          : mode === "popover"
            ? 320
            : mode === "controls"
              ? 193
              : 180,
        height: fullSurface
          ? display.bounds.height
          : mode === "popover"
            ? 540
            : mode === "controls"
              ? 42
              : 180,
        show: false,
        frame: false,
        resizable: false,
        maximizable: false,
        minimizable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        transparent: mode !== "popover",
        backgroundColor: mode === "popover" ? "#18181b" : "#00000000",
        webPreferences: {
          preload: options.preload,
          session: captureSession,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      });
      options.registerWindow(window);
      windows.set(mode, window);
      if (mode !== "popover") window.setContentProtection(true);
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event) => event.preventDefault());
      window.on("closed", () => {
        if (windows.get(mode) === window) windows.delete(mode);
      });
      if (mode === "popover")
        window.on("blur", () => {
          if (!active) {
            send("popover", "hide");
            window.hide();
          }
        });
      await window.loadFile(document, {
        hash:
          mode === "bubble" && cameraDeviceId
            ? `${mode}?cameraDeviceId=${encodeURIComponent(cameraDeviceId)}`
            : mode,
      });
      if (disposed) {
        window.destroy();
        throw new Error("Recorder closed");
      }
      return window;
    })();
    loading.set(mode, work);
    try {
      return await work;
    } finally {
      loading.delete(mode);
    }
  }
  const overlays = createRecorderOverlays({
    window: (mode) => windowFor(mode),
    existing: (mode) => windows.get(mode),
    display: captureDisplay,
    hideRecorder: () => windows.get("popover")?.hide(),
    showRecorder: () => {
      const window = windows.get("popover");
      if (!disposed && window && !window.isDestroyed()) window.showInactive();
    },
  });
  function idle() {
    active = false;
    overlays.clear();
    for (const shortcut of controlShortcuts) Electron.globalShortcut.unregister(shortcut);
    controlShortcuts.clear();
    for (const mode of ["controls", "bubble"] as const) {
      windows.get(mode)?.destroy();
      windows.delete(mode);
    }
  }
  async function show(anchor?: Bounds) {
    if (disposed) throw new Error("Recorder closed");
    if (active) {
      windows.get("controls")?.showInactive();
      return;
    }
    const window = await windowFor("popover");
    const display = Electron.screen.getDisplayNearestPoint(Electron.screen.getCursorScreenPoint());
    const target = anchor ??
      options.anchor?.() ?? {
        x: display.workArea.x + display.workArea.width - 180,
        y: display.bounds.y,
        width: 22,
        height: 22,
      };
    const area = Electron.screen.getDisplayMatching(target).workArea;
    const position = recorderPosition(target, area);
    window.setPosition(position.x, position.y);
    window.showInactive();
  }
  const handler = async (
    event: Electron.IpcMainInvokeEvent,
    command: unknown,
    payload: unknown,
  ) => {
    if (
      disposed ||
      !trusted(event.sender) ||
      event.senderFrame !== event.sender.mainFrame ||
      !event.sender.getURL().startsWith(`${baseUrl}#`)
    )
      throw new Error("Untrusted recorder caller");
    const mode = [...windows].find(([, window]) => window.webContents === event.sender)?.[0];
    if (command === "overlayState" && mode !== "popover" && mode !== "bubble")
      return {
        ...JSON.parse(lastStatus),
        ...overlays.state(),
        visible: mode ? windows.get(mode)?.isVisible() === true : false,
      };
    if (
      command === "completeOverlay" &&
      (mode === "countdown" || mode === "region") &&
      object(payload)
    )
      return overlays.complete(mode, payload.result);
    if (
      command === "overlayLayout" &&
      mode === "controls" &&
      object(payload) &&
      typeof payload.width === "number" &&
      typeof payload.height === "number" &&
      Number.isFinite(payload.width) &&
      Number.isFinite(payload.height)
    ) {
      const window = windows.get("controls");
      if (window && !window.isDestroyed()) {
        const area = captureDisplay().workArea;
        const width = Math.max(120, Math.min(640, Math.ceil(payload.width)));
        const height = Math.max(32, Math.min(400, Math.ceil(payload.height)));
        window.setSize(width, height);
        window.setPosition(
          area.x + Math.round((area.width - width) / 2),
          area.y + area.height - height - 28,
        );
      }
      return;
    }
    if (
      command === "control" &&
      mode === "controls" &&
      object(payload) &&
      ["pause", "resume", "stop", "discard", "restart"].includes(String(payload.action))
    ) {
      send("popover", String(payload.action));
      return;
    }
    if (mode !== "popover") throw new Error("Recorder operation unavailable");
    if (command === "show") return show();
    if (command === "countdown" || command === "selectRegion") {
      if (!current() || !captureIdentity)
        throw new Error("Recording workspace changed before capture");
      return overlays.open(command === "countdown" ? "countdown" : "region");
    }
    if (command === "prepare") {
      const epoch = ++uploadEpoch;
      stopWatching();
      ownedSession = options.session();
      captureIdentity = undefined;
      captureId = NodeCrypto.randomUUID();
      spooled = false;
      completed = undefined;
      const owner = ownedSession;
      const changed = (_event: Electron.Event, cookie: Electron.Cookie) => {
        if (cookie.httpOnly) invalidate();
      };
      owner.cookies.on("changed", changed);
      stopWatching = () => owner.cookies.removeListener("changed", changed);
      const response = await owner.fetch(
        "https://beta.clips.agent-native.com/_agent-native/auth/session",
        { credentials: "include", redirect: "error" },
      );
      if (!current() || uploadEpoch !== epoch)
        throw new Error("Recording workspace changed before capture");
      if (!response.ok) throw new Error("Sign into Clips before starting a recording");
      const value: unknown = await response.json();
      if (!current() || uploadEpoch !== epoch)
        throw new Error("Recording workspace changed before capture");
      if (!object(value) || typeof value.email !== "string" || !value.email.trim())
        throw new Error("Sign into Clips before starting a recording");
      captureIdentity = JSON.stringify([
        value.email.trim().toLowerCase(),
        value.userId ?? value.authUserId ?? null,
        value.orgId ?? null,
      ]);
      lastStatus = JSON.stringify({ phase: "recording", elapsedMs: 0 });
      return;
    }
    if (command === "permissions") return recorderPermissions(options.platform);
    if (command === "openPermission" && object(payload))
      return openRecorderPermission(options.platform, payload.pane);
    if (
      command === "resize" &&
      object(payload) &&
      typeof payload.height === "number" &&
      Number.isFinite(payload.height)
    ) {
      const window = windows.get("popover");
      if (window && !window.isDestroyed()) {
        const area = Electron.screen.getDisplayNearestPoint(
          Electron.screen.getCursorScreenPoint(),
        ).workArea;
        window.setSize(320, Math.max(180, Math.min(Math.ceil(payload.height), area.height)));
      }
      return;
    }
    if (command === "library") {
      if (!options.openLibrary) throw new Error("Library is unavailable. Try reopening the app.");
      options.openLibrary();
      return;
    }
    if (command === "settings") {
      if (!options.openSettings)
        throw new Error("Settings are unavailable. Try reopening the app.");
      options.openSettings();
      return;
    }
    if (
      command === "sources" &&
      object(payload) &&
      ["screen", "window"].includes(String(payload.kind))
    ) {
      if (
        options.platform === "darwin" &&
        Electron.systemPreferences.getMediaAccessStatus("screen") !== "granted"
      )
        throw new Error(
          "Screen recording permission required: open System Settings > Privacy & Security > Screen & System Audio Recording and enable Agent-Native, then restart it.",
        );
      const sources = await Electron.desktopCapturer.getSources({
        types: [payload.kind as "screen" | "window"],
        thumbnailSize: { width: 0, height: 0 },
      });
      if (payload.kind === "screen") {
        const primary = String(Electron.screen.getPrimaryDisplay().id);
        sources.sort((a, b) => Number(b.display_id === primary) - Number(a.display_id === primary));
      }
      return sources.map(({ id, name }) => ({ id, name }));
    }
    if (command === "select" && object(payload) && typeof payload.id === "string") {
      const sources = await Electron.desktopCapturer.getSources({
        types: ["screen", "window"],
        thumbnailSize: { width: 0, height: 0 },
      });
      selected = sources.find(({ id }) => id === payload.id);
      selectedAudio = payload.systemAudio === true;
      if (!selected) throw new Error("Choose an available recording source");
      return;
    }
    if (command === "recording" && object(payload)) {
      if (!current() || !captureIdentity)
        throw new Error("Recording workspace changed before capture");
      const epoch = uploadEpoch;
      active = true;
      const area = captureDisplay().workArea;
      const controls = await windowFor("controls");
      if (!current() || epoch !== uploadEpoch) {
        idle();
        throw new Error("Recording workspace changed");
      }
      controls.setPosition(area.x + Math.round((area.width - 193) / 2), area.y + area.height - 70);
      controls.showInactive();
      send("controls", lastStatus);
      for (const [shortcut, command] of [
        ["Alt+Shift+P", "toggle-pause"],
        ["Alt+Shift+R", "confirm-restart"],
        ["Alt+Shift+C", "confirm-delete"],
      ] as const) {
        if (controlShortcuts.has(shortcut) || Electron.globalShortcut.isRegistered(shortcut))
          continue;
        if (
          Electron.globalShortcut.register(shortcut, () =>
            command === "toggle-pause" ? send("popover", command) : send("controls", command),
          )
        )
          controlShortcuts.add(shortcut);
      }
      if (payload.region !== undefined) {
        if (!normalizedRegion(payload.region)) throw new Error("Invalid recording region");
        await overlays.showBorder(payload.region);
        if (!current() || epoch !== uploadEpoch) {
          idle();
          throw new Error("Recording workspace changed");
        }
      }
      if (payload.camera === true) {
        const deviceId =
          typeof payload.cameraDeviceId === "string" && payload.cameraDeviceId.length <= 1024
            ? payload.cameraDeviceId
            : undefined;
        const bubble = await windowFor("bubble", deviceId);
        if (!current() || epoch !== uploadEpoch) {
          idle();
          throw new Error("Recording workspace changed");
        }
        bubble.setPosition(area.x + 28, area.y + area.height - 220);
        bubble.showInactive();
      }
      windows.get("popover")?.hide();
      return;
    }
    if (
      command === "status" &&
      object(payload) &&
      ["recording", "paused"].includes(String(payload.phase)) &&
      typeof payload.elapsedMs === "number" &&
      Number.isFinite(payload.elapsedMs) &&
      payload.elapsedMs >= 0
    ) {
      lastStatus = JSON.stringify({
        phase: payload.phase,
        elapsedMs: payload.elapsedMs,
        micLevel:
          typeof payload.micLevel === "number" && Number.isFinite(payload.micLevel)
            ? Math.max(0, Math.min(1, payload.micLevel))
            : 0,
      });
      send("controls", lastStatus);
      return;
    }
    if (command === "idle") {
      idle();
      await show();
      return;
    }
    if (command === "discardPending") {
      uploader.discardPending();
      spooled = false;
      captureId = undefined;
      completed = undefined;
      return;
    }
    if (command === "copyLink") {
      if (payload !== undefined) throw new Error("Invalid recorder operation");
      if (!current()) throw new Error("Recorder workspace changed");
      if (!completed || completed.epoch !== uploadEpoch)
        throw new Error("No completed recording to copy");
      const link = completed;
      await Electron.clipboard.writeText(link.url);
      if (!current() || completed !== link || link.epoch !== uploadEpoch)
        throw new Error("Recorder workspace changed");
      return { url: link.url };
    }
    if (command === "saveLocal") {
      if (payload !== undefined) throw new Error("Invalid recorder operation");
      if (saving) throw new Error("A local recording save is already running");
      if (!current() || !spooled || !captureId) throw new Error("Local recording copy unavailable");
      const epoch = uploadEpoch;
      const snapshotId = captureId;
      const source = NodePath.join(dir, `${snapshotId}.webm`);
      const owner = windows.get("popover");
      saving = true;
      try {
        const assertBound = () => {
          if (
            disposed ||
            !current() ||
            epoch !== uploadEpoch ||
            captureId !== snapshotId ||
            !spooled
          )
            throw new Error("Recorder workspace changed");
        };
        const failed = () => new Error("Could not save a local copy; the recording was kept");
        const dialogOptions = { title: "Save recording", defaultPath: "Recording.webm" };
        const choice = owner
          ? await Electron.dialog.showSaveDialog(owner, dialogOptions)
          : await Electron.dialog.showSaveDialog(dialogOptions);
        assertBound();
        if (choice.canceled || !choice.filePath) return { status: "cancelled" };
        const constants = NodeFSP.constants;
        if (typeof constants.O_NOFOLLOW !== "number")
          throw new Error("Local recording copy unavailable");
        const initial = await NodeFSP.lstat(source).catch(() => undefined);
        if (!initial?.isFile() || !(initial.size > 0) || initial.size > 512 * 1024 * 1024)
          throw new Error("Local recording copy unavailable");
        const sourceHandle = await NodeFSP.open(
          source,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        ).catch(() => undefined);
        if (!sourceHandle) throw new Error("Local recording copy unavailable");
        let destinationHandle: Awaited<ReturnType<typeof NodeFSP.open>> | undefined;
        let destinationCloseAttempted = false;
        try {
          const opened = await sourceHandle.stat();
          if (
            !opened.isFile() ||
            opened.dev !== initial.dev ||
            opened.ino !== initial.ino ||
            !(opened.size > 0) ||
            opened.size > 512 * 1024 * 1024
          )
            throw new Error("Local recording copy unavailable");
          assertBound();
          destinationHandle = await NodeFSP.open(
            choice.filePath,
            constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
            0o600,
          ).catch(() => undefined);
          if (!destinationHandle) throw failed();
          let position = 0;
          while (position < opened.size) {
            assertBound();
            const length = Math.min(64 * 1024, opened.size - position);
            const chunk = Buffer.alloc(length);
            const bytesRead = await sourceHandle
              .read(chunk, 0, length, position)
              .then((result) => result.bytesRead)
              .catch(() => 0);
            if (bytesRead <= 0) throw failed();
            assertBound();
            let written = 0;
            while (written < bytesRead) {
              assertBound();
              const bytesWritten = await destinationHandle
                .write(chunk, written, bytesRead - written)
                .then((result) => result.bytesWritten)
                .catch(() => 0);
              if (bytesWritten <= 0) throw failed();
              written += bytesWritten;
            }
            position += bytesRead;
          }
          assertBound();
          try {
            await destinationHandle.sync();
          } catch {
            throw failed();
          }
          assertBound();
          destinationCloseAttempted = true;
          try {
            await destinationHandle.close();
          } catch {
            throw failed();
          }
        } finally {
          if (destinationHandle && !destinationCloseAttempted)
            await destinationHandle.close().catch(() => {});
          await sourceHandle.close().catch(() => {});
        }
        assertBound();
        return { status: "saved" };
      } finally {
        saving = false;
      }
    }
    if (command === "close") {
      windows.get("popover")?.hide();
      return;
    }
    if (
      command === "upload" &&
      object(payload) &&
      payload.bytes instanceof ArrayBuffer &&
      payload.bytes.byteLength > 0 &&
      payload.bytes.byteLength <= 512 * 1024 * 1024 &&
      typeof payload.mimeType === "string" &&
      /^video\/webm(?:;codecs=[a-z0-9,]+)?$/.test(payload.mimeType) &&
      typeof payload.durationMs === "number" &&
      Number.isFinite(payload.durationMs) &&
      payload.durationMs > 0
    ) {
      const title = normalizeTitle(payload.title);
      idle();
      const window = await windowFor("popover");
      window.showInactive();
      const epoch = uploadEpoch;
      if (!captureId) captureId = NodeCrypto.randomUUID();
      if (!spooled) {
        await NodeFSP.writeFile(
          NodePath.join(dir, `${captureId}.webm`),
          new Uint8Array(payload.bytes),
          { mode: 0o600, flag: "wx" },
        );
        spooled = true;
        await NodeFSP.writeFile(
          NodePath.join(dir, `${captureId}.json`),
          JSON.stringify({
            mimeType: payload.mimeType,
            durationMs: payload.durationMs,
            bytes: payload.bytes.byteLength,
            ...(title === undefined ? {} : { title }),
          }),
          { mode: 0o600, flag: "wx" },
        );
      }
      const result = await uploader.upload({
        bytes: payload.bytes,
        mimeType: payload.mimeType,
        durationMs: payload.durationMs,
        hasCamera: payload.hasCamera === true,
        hasAudio: payload.hasAudio === true,
        ...(typeof payload.width === "number" ? { width: payload.width } : {}),
        ...(typeof payload.height === "number" ? { height: payload.height } : {}),
        ...(title === undefined ? {} : { title }),
      });
      if (disposed || epoch !== uploadEpoch) throw new Error("Recorder workspace changed");
      completed = { url: result.url, epoch };
      return result;
    }
    throw new Error("Invalid recorder operation");
  };
  Electron.ipcMain.handle(channel, handler);
  const shortcut = "CommandOrControl+Shift+L";
  const registered =
    !Electron.globalShortcut.isRegistered(shortcut) &&
    Electron.globalShortcut.register(shortcut, () => {
      void show().catch(options.onError);
    });
  if (!registered) options.onError(new Error("Clips shortcut is already in use"));
  function invalidate() {
    uploadEpoch++;
    captureIdentity = undefined;
    completed = undefined;
    send("popover", "revoke");
    idle();
    ownedSession = undefined;
  }
  return {
    show,
    invalidate,
    dispose() {
      if (disposed) return;
      disposed = true;
      completed = undefined;
      stopWatching();
      overlays.clear();
      for (const shortcut of controlShortcuts) Electron.globalShortcut.unregister(shortcut);
      controlShortcuts.clear();
      if (registered) Electron.globalShortcut.unregister(shortcut);
      Electron.ipcMain.removeHandler(channel);
      captureSession.setDisplayMediaRequestHandler(null);
      captureSession.setPermissionCheckHandler(null);
      captureSession.setPermissionRequestHandler(null);
      for (const window of windows.values()) if (!window.isDestroyed()) window.destroy();
      windows.clear();
    },
  };
}
