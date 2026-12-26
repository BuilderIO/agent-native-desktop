// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Main owns the local recorder document
// and private recovery files, and the menu-bar deadman mirrors the source tray loop (src-tauri/src/tray.rs 451-462):
// a wall-clock 1s check that clears a stale recording state.
import * as Electron from "electron";
import * as DateTime from "effect/DateTime";
import { createBubbleHost } from "./BubbleHost.ts";
import { createRecordingLifetime } from "./RecordingLifetime.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeCrypto from "node:crypto";
import { createRecorderOverlays, normalizedRegion, type OverlayMode } from "./OverlayHost.ts";
import { recorderPermissions, openRecorderPermission } from "./Permissions.ts";
import { createScreenPermissionRecovery } from "./ScreenPermissionRecovery.ts";
import { DEFAULT_RECORDING_SHORTCUTS, recordingShortcuts } from "./RecordingShortcuts.ts";
import { buildCaptureTitle } from "./CaptureTitle.ts";
import { injectWebmDuration, shouldPatchWebmDuration } from "./WebmDuration.ts";
import { activeWindow } from "../../snapShot/ActiveWindow.ts";
import { readStoredPreferences } from "./LocalFeatureConfigServices.ts";
import { recorderHtml } from "./RecorderPage.ts";
import { createClipUpload, type ClipUploadInput } from "./Upload.ts";
import { SettingsError } from "./SettingsBackend.ts";
import { createSettingsHost, type SettingsHostOptions } from "./SettingsHost.ts";
import { createLiveCaptureSpool } from "./LiveCaptureSpool.ts";
import { createDurableSpool } from "./DurableSpool.ts";
import { trackLocalModWork, withLocalModWork } from "../../electron/LocalModActivity.ts";
import { createRecoveryStore, exportRecordingFile } from "./RecoveryStore.ts";
import { createRecordingFailureNotifier } from "./RecordingFailureNotification.ts";

const notifyRecordingFailure = createRecordingFailureNotifier();

type Bounds = { x: number; y: number; width: number; height: number };
type Mode =
  | "popover"
  | "controls"
  | "bubble"
  | "settings"
  | "sign-in"
  | "guides-editor"
  | OverlayMode;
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

/** Default resolver: the OS foreground window, wrapped so a failure can never break the popover. */
async function defaultActiveWindowContext(): Promise<{
  appName?: string;
  windowTitle?: string;
} | null> {
  try {
    const window = await activeWindow("darwin");
    if (!window) return null;
    return { appName: window.owner.name, windowTitle: window.title };
  } catch {
    return null;
  }
}

export async function createRecorderHost(options: {
  stateDir: string;
  platform: string;
  anchor?(): Bounds | undefined;
  preload: string;
  /** Clips app base URL; actions/links are app-prefixed, the auth session is at its origin root. */
  serviceBaseUrl?: string;
  session(): Electron.Session;
  openClip(id: string): void;
  openLibrary?(): void;
  openSettings?(): void;
  relaunchApp?(): Promise<void>;
  settings?: Omit<SettingsHostOptions, "stateDir" | "platform" | "session" | "isCurrent">;
  /** Foreground window used for the suggested clip title; injectable so tests never touch the OS. */
  activeWindowContext?(): Promise<{ appName?: string; windowTitle?: string } | null>;
  registerWindow(window: Electron.BrowserWindow): void;
  /** Source tray.rs `tray_recording_status`: the menu bar shows the timer and the stop glyph while a recording runs. */
  onRecordingStatus?(status: { active: boolean; paused: boolean; elapsedMs: number }): void;
  /** Source tray.rs 421-434: a menu-bar click toggles the popover when nothing is recording. */
  toggle?(): void;
  onError(error: unknown): void;
}) {
  const screenRecovery = createScreenPermissionRecovery(
    options.platform,
    options.preload,
    process.resourcesPath,
  );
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
  // Labs mounts Clips at /clips with app-prefixed actions but keeps the shared workspace auth
  // session at the origin root; beta.clips serves both from its own origin, so the default beta
  // value preserves current behaviour until the catalog decision passes the Labs base in.
  const serviceBaseUrl = options.serviceBaseUrl ?? "https://beta.clips.agent-native.com";
  const authSessionUrl = new URL("/_agent-native/auth/session", serviceBaseUrl).href;

  const windows = new Map<Mode, Electron.BrowserWindow>();
  const loading = new Map<Mode, Promise<Electron.BrowserWindow>>();
  const captureSession = Electron.session.fromPartition("clips-recorder");
  let disposed = false;
  // Orchestrator 11/6: the recording lifetime is a state machine (RecordingLifetime.ts); `active` is read from
  // it, never assigned, so the transitions are testable without a window.
  const lifetime = createRecordingLifetime();
  const active = () => lifetime.active;
  let settingsSession: Electron.Session | undefined;
  let settingsHost: ReturnType<typeof createSettingsHost> | undefined;
  let stopSettingsWatching = () => {};
  const closeSettingsScope = () => {
    stopSettingsWatching();
    stopSettingsWatching = () => {};
    settingsHost?.dispose();
    settingsHost = undefined;
    settingsSession = undefined;
    for (const mode of ["settings", "sign-in"] as const) {
      windows.get(mode)?.destroy();
      windows.delete(mode);
    }
  };
  const settingsCurrent = () => {
    try {
      return !disposed && !!settingsSession && options.session() === settingsSession;
    } catch {
      return false;
    }
  };
  async function openSettingsSurface(mode: "settings" | "sign-in", advanced = false) {
    if (!options.settings) throw new Error("Settings are unavailable. Try reopening the app.");
    if (!settingsHost || !settingsCurrent()) {
      closeSettingsScope();
      const owner = options.session();
      settingsSession = owner;
      const settingsSource = options.settings;
      settingsHost = createSettingsHost({
        ...settingsSource,
        // Source config.rs:388 runs reconcile_region_guides after every feature-config save, which is how
        // "keep guides visible" takes effect the moment it is toggled.
        services: {
          ...settingsSource.services,
          // Every feature-config write goes through setFeatureConfig (the service coordinator's patch
          // ends there), so the guides reconcile here like config.rs:388 does after a save.
          setFeatureConfig: async (owner: never, config: never) => {
            await settingsSource.services.setFeatureConfig(owner, config);
            await reapplyCaptureExclusion();
            await refreshAutoHidePopover();
            await reconcileGuides();
          },
        },
        stateDir: options.stateDir,
        serviceBaseUrl,
        platform: options.platform,
        session: () => owner,
        isCurrent: () => settingsSession === owner && settingsCurrent(),
        // Source app.tsx 7359-7365 / clips/mod.rs:1156: "Edit" on Screen region guides opens the guide
        // editor overlay. That window belongs to this host, not to the settings services.
        onShowRegionGuideEditor: () => openGuidesEditor(),
        onOpenFolder: (folder) => openStateFolder(folder),
        // Source app.tsx set_custom_shortcuts: the recorder's own shortcuts are saved through this
        // host and act through the recorder. Voice dictation belongs to the shell's Voice app, so
        // that key is refused here rather than registered as a dead accelerator.
        handlesShortcut: (key) => key !== "voiceCustomShortcut",
        shortcutAction: (key) => {
          if (key === "popoverShortcut") {
            void show().catch(options.onError);
            return;
          }
          if (key === "recordShortcut") {
            recordShortcutAction();
            return;
          }
          if (key === "pauseShortcut") pauseRecordingAction();
          if (key === "cancelShortcut") cancelRecordingAction();
        },
        setShortcut: (key, value, previous) => shortcutPreferenceSaved(key, value, previous),
      });
      const host = settingsHost;
      const changed = (_event: Electron.Event, cookie: Electron.Cookie) => {
        if (cookie.httpOnly && settingsHost === host) closeSettingsScope();
      };
      owner.cookies.on("changed", changed);
      stopSettingsWatching = () => owner.cookies.removeListener("changed", changed);
    }
    const host = settingsHost;
    windows.get(mode)?.destroy();
    const window = await windowFor(mode, undefined, advanced ? "advanced" : undefined);
    if (
      !settingsCurrent() ||
      settingsHost !== host ||
      windows.get(mode) !== window ||
      window.isDestroyed()
    ) {
      if (!window.isDestroyed()) window.destroy();
      throw new Error("Recorder workspace changed");
    }
    window.showInactive();
    dismissPopover();
  }
  let selected: Electron.DesktopCapturerSource | undefined;
  let selectedAudio = false;
  let bubbleCameraDeviceId: string | undefined;
  let bubbleCutout = false;
  let bubblePurpose: "preview" | "recording" | undefined;
  let bubbleGeneration = 0;
  let popoverOpen = false;
  let suppressingHideTeardown = false;
  const isPopoverVisible = () => {
    const popover = windows.get("popover");
    return popoverOpen && !!popover && !popover.isDestroyed() && popover.isVisible();
  };
  function destroyBubble() {
    bubbleGeneration++;
    bubblePurpose = undefined;
    bubbleHost.stop();
    const bubble = windows.get("bubble");
    windows.delete("bubble");
    loading.delete("bubble");
    if (bubble && !bubble.isDestroyed()) bubble.destroy();
  }
  function hidePopoverForRecording() {
    popoverOpen = false;
    const popover = windows.get("popover");
    if (!popover || popover.isDestroyed()) return;
    suppressingHideTeardown = true;
    try {
      popover.hide();
    } finally {
      suppressingHideTeardown = false;
    }
  }
  function dismissPopover() {
    popoverOpen = false;
    const popover = windows.get("popover");
    if (!active()) {
      destroyBubble();
      send("popover", "hide");
    }
    if (!popover || popover.isDestroyed()) return;
    suppressingHideTeardown = true;
    try {
      popover.hide();
    } finally {
      suppressingHideTeardown = false;
    }
  }
  let ownedSession: Electron.Session | undefined;
  let captureIdentity: string | undefined;
  let retainedCaptureIdentity: string | undefined;
  let captureId: string | undefined;
  // Source clips-local-export: the saved copy needs the recording's own duration to patch its container.
  let captureDurationMs = 0;
  let spooled = false;
  let completed: { id: string; url: string; epoch: number } | undefined;
  let completionState:
    | {
        doneStage: "finishing" | "uploading" | "uploaded" | "failed";
        uploadProgress?: number;
        durationMs: number;
        savedLocally: boolean;
        viewUrl?: string;
      }
    | undefined;
  let stopWatching = () => {};
  let uploadEpoch = 0;
  let saving = false;
  let uploadInFlight = false;
  let restoreOperation: { id: string; controller: AbortController } | undefined;
  const spool = createDurableSpool(dir);
  const recovery = createRecoveryStore(dir);
  const liveSpool = createLiveCaptureSpool(dir);
  let liveCaptureAttempted = false;
  let lastStatus = JSON.stringify({ phase: "recording", elapsedMs: 0 });
  // Source tray.rs 451-462: a 1s loop clears the menu-bar recording state when the page stops writing status for 2.5s,
  // so a hung or crashed surface cannot leave a timer ticking in the menu bar.
  let lastStatusAt = 0;
  let statusDeadman: ReturnType<typeof setInterval> | undefined;
  const watchStatusDeadman = () => {
    lastStatusAt = Date.now();
    if (statusDeadman) return;
    statusDeadman = setInterval(() => {
      if (disposed || !lifetime.active) return;
      if (Date.now() - lastStatusAt <= 2500) return;
      options.onRecordingStatus?.({ active: false, paused: false, elapsedMs: 0 });
    }, 1000);
  };
  const stopStatusDeadman = () => {
    if (!statusDeadman) return;
    clearInterval(statusDeadman);
    statusDeadman = undefined;
  };
  const LIVE_STATUS_STALE_MS = 5 * 60 * 1_000;
  const MEMORY_CAPTURE_HOLD_MS = 30 * 60 * 1_000;
  const FLUSH_QUIT_TIMEOUT_MS = 10_000;
  let lastLiveHeartbeatAt: number | undefined;
  let lastCaptureEndedAt: number | undefined;
  let lastUnsavedUpload:
    | {
        captureId: string;
        identity: string;
        bytes: ArrayBuffer;
        mimeType: string;
        durationMs: number;
        title: string;
      }
    | undefined;
  const popoverAlive = () => {
    const popover = windows.get("popover");
    return popover !== undefined && !popover.isDestroyed();
  };
  // Compute both update-hold reasons fresh from live objects:
  // 1. Live capture right now: recorder popover exists and is recording or paused with recent status (<5 min).
  // 2. Recorded data only in memory (!spooled): at most 30 minutes after the capture ended (or 5 min silence).
  const hasInMemoryOnlyData = () =>
    !disposed &&
    popoverAlive() &&
    captureId !== undefined &&
    !spooled &&
    completed === undefined &&
    (lifetime.state === "finishing" ||
      (uploadInFlight && restoreOperation === undefined) ||
      lifetime.state === "failed" ||
      lastUnsavedUpload?.captureId === captureId);
  const untrackRecording = trackLocalModWork(() => {
    if (disposed || !popoverAlive()) return false;
    const now = Date.now();
    if (lifetime.active) {
      if (lastLiveHeartbeatAt === undefined) return true;
      const silenceMs = now - lastLiveHeartbeatAt;
      if (silenceMs < LIVE_STATUS_STALE_MS) return true;
      const endedAt = lastLiveHeartbeatAt + LIVE_STATUS_STALE_MS;
      return (
        captureId !== undefined &&
        !spooled &&
        completed === undefined &&
        now - endedAt < MEMORY_CAPTURE_HOLD_MS
      );
    }
    return (
      hasInMemoryOnlyData() &&
      lastCaptureEndedAt !== undefined &&
      now - lastCaptureEndedAt < MEMORY_CAPTURE_HOLD_MS
    );
  });
  const current = () => {
    if (disposed || !ownedSession) return false;
    try {
      return options.session() === ownedSession;
    } catch {
      return false;
    }
  };
  const uploader = createClipUpload({
    serviceBaseUrl,
    session: () => {
      if (!current()) throw new Error("Clips workspace changed; recording kept locally");
      return ownedSession!;
    },
    isCurrent: current,
    expectedIdentity: () => captureIdentity,
    onProgress: (uploadProgress) => {
      if (!completionState || completionState.doneStage !== "uploading") return;
      completionState = { ...completionState, uploadProgress };
      publishCompletion();
    },
    open: (id) => {
      try {
        options.openClip(id);
      } catch {
        options.onError(new Error("The recording was saved but could not be opened."));
      }
    },
    async save(_bytes, metadata) {
      if (!spooled || !captureId || !captureIdentity)
        throw new Error("Local recording recovery copy unavailable");
      const id = captureId;
      const identity = captureIdentity;
      await spool.attachUpload(id, metadata.id, identity, () => assertCapture(id, identity));
    },
    async checkpoint(value) {
      if (!captureId || !captureIdentity)
        throw new Error("Local recording recovery copy unavailable");
      const id = captureId;
      const identity = captureIdentity;
      await spool.checkpoint(id, value, () => assertCapture(id, identity));
    },
  });
  function assertCapture(id: string, identity: string) {
    if (!current() || captureId !== id || captureIdentity !== identity)
      throw new Error("Recording workspace changed; the local recording was kept");
  }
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
  captureSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const allowed = () =>
      !disposed && trusted(contents) && contents.getURL().startsWith(`${baseUrl}#`);
    if (!allowed() || (permission !== "media" && permission !== "display-capture"))
      return callback(false);
    if (permission !== "media" || options.platform !== "darwin") return callback(true);
    const types = "mediaTypes" in details ? details.mediaTypes : undefined;
    // Electron 44 sends an empty media list for getDisplayMedia. The display
    // handler below still requires this recorder's explicit source selection.
    if (types === undefined || types.some((kind) => kind !== "audio" && kind !== "video"))
      return callback(false);
    const grant = async () => {
      for (const type of types) {
        if (!allowed()) return false;
        const kind = type === "audio" ? "microphone" : "camera";
        const status = Electron.systemPreferences.getMediaAccessStatus(kind);
        if (status === "granted") continue;
        if (
          status !== "not-determined" ||
          !(await Electron.systemPreferences.askForMediaAccess(kind))
        )
          return false;
      }
      return allowed();
    };
    void grant().then(callback, () => callback(false));
  });
  captureSession.setDisplayMediaRequestHandler((request, callback) => {
    const owner = windows.get("popover");
    if (disposed || !owner || request.frame !== owner.webContents.mainFrame || !selected)
      return callback({});
    callback({
      video: selected,
      ...(selectedAudio && request.audioRequested ? { audio: "loopback" as const } : {}),
    });
  });
  // Source util.rs:340-356 reapply_capture_exclusion_to_overlays: the guides and the region border are
  // always capture-excluded, every other recorder window is excluded unless "Show Clips in screen
  // captures" is on, and that setting takes effect the moment it changes (config.rs:383-388).
  const privateWindow = (mode: Mode) =>
    mode === "guides" || mode === "guides-editor" || mode === "border";
  // Source auto_hide_popover_enabled (config.rs:340-341) defaults to true; the port also honours the
  // older local preference so an existing settings file keeps working. Cached because the source reads it
  // synchronously on blur (lib.rs:112); show() and every feature-config write refresh it.
  let autoHidePopover = true;
  async function refreshAutoHidePopover() {
    const preferences: Record<string, unknown> = await readStoredPreferences(
      options.stateDir,
    ).catch(() => ({}));
    if (preferences.hideWhenInactive === true) autoHidePopover = true;
    else if (preferences.hideWhenInactive === false) autoHidePopover = false;
    else {
      const config = await featureConfigForEditor();
      autoHidePopover = !(
        object(config) && (config as Record<string, unknown>).autoHidePopoverEnabled === false
      );
    }
  }
  async function captureExclusionVisible() {
    const config = await featureConfigForEditor();
    return object(config) && (config as Record<string, unknown>).showInScreenCapture === true;
  }
  function applyCaptureExclusion(mode: Mode, window: Electron.BrowserWindow, visible: boolean) {
    window.setContentProtection(privateWindow(mode) || !visible);
  }
  async function reapplyCaptureExclusion() {
    const visible = await captureExclusionVisible();
    for (const [mode, window] of windows)
      if (!window.isDestroyed()) applyCaptureExclusion(mode, window, visible);
  }
  // Source clips/mod.rs:1140-1155 reconcile_region_guides: outside a recording, the outlines stay on
  // screen only when the person asked to keep them visible; every feature-config save re-runs this.
  async function reconcileGuides() {
    if (active()) return;
    const config = await featureConfigForEditor();
    const guides = object(config?.regionGuides) ? config?.regionGuides : undefined;
    const rects = Array.isArray(guides?.rects) ? (guides.rects as never[]) : [];
    const show = guides?.alwaysVisible === true && guides?.enabled !== false && rects.length > 0;
    await overlays.showGuides(show ? rects : []);
  }
  async function featureConfigForEditor() {
    if (!options.settings) return undefined;
    try {
      return await options.settings.services.getFeatureConfig(options.session());
    } catch {
      return undefined;
    }
  }
  // Source app.tsx 4887/4895: the Troubleshooting rows open real folders. Drafts live in this state
  // directory (the spool keeps them); logs are the app's own log directory.
  async function openStateFolder(folder: "drafts" | "logs") {
    const target = folder === "drafts" ? dir : Electron.app.getPath("logs");
    await NodeFSP.mkdir(target, { recursive: true, mode: 0o700 }).catch(() => {});
    const failure = await Electron.shell.openPath(target);
    if (failure) throw new Error("The folder could not be opened.");
  }
  // Source show_region_guide_editor (clips/mod.rs:1156): one editor window on the monitor.
  async function openGuidesEditor() {
    const window = await windowFor("guides-editor");
    if (window.isDestroyed()) return;
    window.setBounds(captureDisplay().bounds);
    window.showInactive();
  }
  const send = (mode: Mode, command: string) => {
    const window = windows.get(mode);
    if (window && !window.isDestroyed()) window.webContents.send(commandChannel, command);
  };
  async function loadBubbleSize(): Promise<"small" | "medium"> {
    const text = await NodeFSP.readFile(NodePath.join(dir, "bubble-size.json"), "utf8").catch(
      () => "null",
    );
    try {
      return JSON.parse(text) === "medium" ? "medium" : "small";
    } catch {
      return "small";
    }
  }
  const bubbleHost = createBubbleHost({
    window: () => windows.get("bubble"),
    cameraDeviceId: () => bubbleCameraDeviceId,
    cutout: () => bubbleCutout,
    close: () => {
      send("popover", "camera-off");
      destroyBubble();
    },
    notify: (state) => send("bubble", JSON.stringify(state)),
    loadSize: loadBubbleSize,
    saveSize: async (size) => {
      const temp = NodePath.join(dir, `.${NodeCrypto.randomUUID()}.tmp`);
      const file = await NodeFSP.open(temp, "wx", 0o600);
      try {
        await file.writeFile(JSON.stringify(size));
        await file.sync();
      } finally {
        await file.close();
      }
      await NodeFSP.rename(temp, NodePath.join(dir, "bubble-size.json"));
      const directory = await NodeFSP.open(dir, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    },
  });
  function captureDisplay() {
    return (
      Electron.screen
        .getAllDisplays()
        .find((display) => String(display.id) === selected?.display_id) ??
      Electron.screen.getDisplayNearestPoint(Electron.screen.getCursorScreenPoint())
    );
  }
  async function windowFor(
    mode: Mode,
    cameraDeviceId?: string,
    settingsTab?: "advanced",
    requestedBubblePurpose: "preview" | "recording" = "recording",
    expectedBubbleGeneration = bubbleGeneration,
  ) {
    const loadingWindow = loading.get(mode);
    if (loadingWindow) return loadingWindow;
    const existing = windows.get(mode);
    if (existing && !existing.isDestroyed()) return existing;
    const pending = Promise.withResolvers<Electron.BrowserWindow>();
    const work = pending.promise;
    loading.set(mode, work);
    const epoch = uploadEpoch;
    void (async () => {
      const fullSurface = [
        "countdown",
        "region",
        "guides",
        "border",
        "preparing",
        "guides-editor",
      ].includes(mode);
      const bubbleExtent = mode === "bubble" && (await loadBubbleSize()) === "medium" ? 288 : 216;
      if (mode === "bubble") {
        bubbleCameraDeviceId = cameraDeviceId;
        try {
          const value: unknown = JSON.parse(
            await NodeFSP.readFile(NodePath.join(dir, "settings.json"), "utf8"),
          );
          bubbleCutout = object(value) && value.cameraCutout === true;
        } catch {
          bubbleCutout = false;
        }
      }
      if (
        mode === "bubble" &&
        (disposed ||
          expectedBubbleGeneration !== bubbleGeneration ||
          (requestedBubblePurpose === "recording"
            ? epoch !== uploadEpoch || !current() || !active()
            : active() || !isPopoverVisible()))
      )
        throw new Error("Camera preview is no longer active");
      const display = captureDisplay();
      const window = new Electron.BrowserWindow({
        width:
          mode === "settings"
            ? 720
            : mode === "sign-in"
              ? 320
              : fullSurface
                ? display.bounds.width
                : mode === "popover"
                  ? 320
                  : mode === "controls"
                    ? 193
                    : bubbleExtent,
        height:
          mode === "settings"
            ? 562
            : mode === "sign-in"
              ? 374
              : fullSurface
                ? display.bounds.height
                : mode === "popover"
                  ? 540
                  : mode === "controls"
                    ? 42
                    : bubbleExtent + 40,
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
      // Excluded until the stored setting says otherwise: the source's default is off (config.rs:239), and
      // resolving it must not block window creation (an await here let a caller use a half-built window).
      applyCaptureExclusion(mode, window, false);
      void captureExclusionVisible()
        .then((visible) => {
          if (!visible || window.isDestroyed()) return;
          applyCaptureExclusion(mode, window, true);
        })
        .catch(() => {});
      // Without skipTransformProcessType Electron briefly turns the app into a UIElement, which drops its Dock tile.
      window.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event) => event.preventDefault());
      if (mode === "popover")
        window.webContents.once("render-process-gone", () => {
          if (windows.get("popover") === window) windows.delete("popover");
          idle();
          releaseCapture();
          window.destroy();
        });
      window.on("closed", () => {
        if (mode === "bubble") {
          bubbleHost.stop();
          if (windows.get("bubble") === window) bubblePurpose = undefined;
        }
        if (mode === "popover") {
          popoverOpen = false;
          if (!active()) destroyBubble();
        }
        // Source lib.rs 188: the floating controls window going away resets the menu-bar item.
        if (mode === "controls")
          options.onRecordingStatus?.({ active: false, paused: false, elapsedMs: 0 });
        if (windows.get(mode) === window) windows.delete(mode);
        if (loading.get(mode) === work) loading.delete(mode);
      });
      if (mode === "popover") {
        window.on("blur", () => {
          if (active() || lifetime.state === "prepared" || lifetime.state === "countdown") return;
          if (windows.get("bubble")?.isFocused?.() === true) return;
          // Source lib.rs:107-160 schedule_popover_dismissal: a blur hides the popover only while
          // "Hide when inactive" is on, which is the source default (config.rs:161-163). The port hid it
          // unconditionally, so turning that row off changed nothing.
          if (!autoHidePopover) return;
          if (windows.get("popover") !== window || window.isDestroyed()) return;
          dismissPopover();
        });
        window.on("hide", () => {
          popoverOpen = false;
          if (suppressingHideTeardown || active()) return;
          if (lifetime.state === "prepared" || lifetime.state === "countdown") return;
          if (windows.get("popover") !== window || window.isDestroyed()) return;
          destroyBubble();
          send("popover", "hide");
        });
      }
      if (mode === "bubble")
        window.on("blur", () => {
          if (active() || lifetime.state === "prepared" || lifetime.state === "countdown") return;
          if (!autoHidePopover) return;
          if (windows.get("bubble") !== window || window.isDestroyed()) return;
          if (windows.get("popover")?.isFocused?.() === true) return;
          dismissPopover();
        });
      try {
        await window.loadFile(document, {
          hash:
            mode === "bubble" && cameraDeviceId
              ? `${mode}?cameraDeviceId=${encodeURIComponent(cameraDeviceId)}`
              : mode === "settings" && settingsTab
                ? `${mode}?tab=${settingsTab}`
                : mode,
        });
      } catch (error) {
        if (!window.isDestroyed()) window.destroy();
        throw error;
      }
      if (disposed) {
        window.destroy();
        throw new Error("Recorder closed");
      }
      if (mode === "bubble" && expectedBubbleGeneration !== bubbleGeneration) {
        if (!window.isDestroyed()) window.destroy();
        return window;
      }
      return window;
    })().then(pending.resolve, pending.reject);
    try {
      return await work;
    } finally {
      if (loading.get(mode) === work) loading.delete(mode);
    }
  }
  const overlays = createRecorderOverlays({
    window: (mode) => windowFor(mode),
    existing: (mode) => windows.get(mode),
    display: captureDisplay,
    hideRecorder: () => hidePopoverForRecording(),
    showRecorder: () => {
      const window = windows.get("popover");
      if (!disposed && window && !window.isDestroyed()) {
        popoverOpen = true;
        window.showInactive();
      }
    },
  });
  function idle() {
    lifetime.send("idle");
    // Source tray.rs `reset_tray_recording` (lib.rs 188): the menu-bar item drops out of its recording state when the
    // recording does, whatever ended it - a normal stop, a crash of the popover, or dispose.
    stopStatusDeadman();
    lastLiveHeartbeatAt = undefined;
    options.onRecordingStatus?.({ active: false, paused: false, elapsedMs: 0 });
    overlays.clear();
    void reconcileGuides();
    windows.get("controls")?.destroy();
    windows.delete("controls");
    loading.delete("controls");
    destroyBubble();
  }
  async function show(anchor?: Bounds) {
    if (disposed) throw new Error("Recorder closed");
    if (active()) {
      const epoch = uploadEpoch;
      const controls = await windowFor("controls");
      if (
        disposed ||
        epoch !== uploadEpoch ||
        windows.get("controls") !== controls ||
        controls.isDestroyed()
      )
        return;
      controls.showInactive();
      return;
    }
    if (options.settings) {
      const owner = options.session();
      const response = await owner.fetch(authSessionUrl, {
        credentials: "include",
        redirect: "error",
      });
      if (disposed || options.session() !== owner) throw new Error("Recorder workspace changed");
      if (response.status === 403 || response.status === 409)
        throw new Error("The sign-in check was refused.");
      if (!response.ok && response.status !== 401)
        throw new Error("Could not verify sign-in. Please try again.");
      const value: unknown = await response.json().catch(() => undefined);
      if (disposed || options.session() !== owner) throw new Error("Recorder workspace changed");
      if (
        object(value) &&
        (value.approvalRequired === true ||
          value.approved === false ||
          ["refused", "denied", "approval_required"].includes(String(value.status)))
      )
        throw new Error("The sign-in check was refused.");
      if (response.status === 401 || (object(value) && value.error === "Not authenticated")) {
        await openSettingsSurface("sign-in");
        return;
      }
      if (!object(value) || typeof value.email !== "string" || !value.email.trim())
        throw new Error("Could not verify sign-in. Please try again.");
    }
    const window = await windowFor("popover");
    if (disposed || window.isDestroyed() || windows.get("popover") !== window) return;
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
    popoverOpen = true;
    window.showInactive();
    // Storage, local recording mode and the session can all change while this window is hidden
    // (Connect storage in the browser, a Settings change, signing in), so ask for a re-read.
    window.webContents.send(commandChannel, "refreshState");
    // Source lib.rs:486 reconciles the guides at startup; showing the recorder is the same moment for a
    // person who asked to keep the outlines visible between recordings.
    await refreshAutoHidePopover();
    void reconcileGuides();
  }
  const publishCompletion = () => {
    if (completionState) send("controls", JSON.stringify(completionState));
  };
  async function recoveryIdentity() {
    if (!current()) {
      if (uploadInFlight || (spooled && !completed)) throw new Error("Recording workspace changed");
      stopWatching();
      ownedSession = options.session();
      ++uploadEpoch;
      cancelReconciliation();
      const owner = ownedSession;
      const changed = (_event: Electron.Event, cookie: Electron.Cookie) => {
        if (cookie.httpOnly) invalidate();
      };
      owner.cookies.on("changed", changed);
      stopWatching = () => owner.cookies.removeListener("changed", changed);
    }
    const owner = ownedSession!;
    const epoch = uploadEpoch;
    const assert = () => {
      if (!current() || owner !== ownedSession || epoch !== uploadEpoch)
        throw new Error("Recorder workspace changed");
    };
    assert();
    const response = await owner.fetch(authSessionUrl, {
      credentials: "include",
      redirect: "error",
    });
    assert();
    if (!response.ok) throw new Error("Sign into Clips before recovering a recording");
    const value: unknown = await response.json();
    assert();
    if (!object(value) || typeof value.email !== "string" || !value.email.trim())
      throw new Error("Sign into Clips before recovering a recording");
    const identity = JSON.stringify([
      value.email.trim().toLowerCase(),
      value.userId ?? value.authUserId ?? null,
      value.orgId ?? null,
    ]);
    if (captureIdentity && captureIdentity !== identity) {
      invalidate();
      throw new Error("Recorder workspace changed");
    }
    captureIdentity = identity;
    return { identity, owner, epoch, assert };
  }
  async function copyRecording(
    assertBound: () => void,
    openSource: () => Promise<{
      handle: NodeFSP.FileHandle;
      size: number;
      mimeType: string;
      durationMs: number;
    }>,
  ) {
    if (saving) throw new Error("A local recording save is already running");
    saving = true;
    try {
      const owner = windows.get("popover");
      const dialogOptions = { title: "Save recording", defaultPath: "Recording.webm" };
      assertBound();
      const choice = await withLocalModWork(() =>
        owner
          ? Electron.dialog.showSaveDialog(owner, dialogOptions)
          : Electron.dialog.showSaveDialog(dialogOptions),
      );
      assertBound();
      if (choice.canceled || !choice.filePath) return { status: "cancelled" };
      const source = await openSource();
      try {
        await exportRecordingFile(choice.filePath, source, assertBound);
        // Source clips-local-export: a MediaRecorder webm has no Duration, so the saved copy cannot be scrubbed.
        // Patch it here, and on any failure keep the file exactly as exported rather than failing the save.
        if (shouldPatchWebmDuration(source.mimeType, source.durationMs, source.size)) {
          try {
            const exported = await NodeFSP.readFile(choice.filePath);
            assertBound();
            const original = new Uint8Array(
              exported.buffer,
              exported.byteOffset,
              exported.byteLength,
            );
            const patched = injectWebmDuration(original, source.durationMs);
            // The transform hands back the same array when it did nothing; only write a real change.
            if (patched !== original) await NodeFSP.writeFile(choice.filePath, patched);
          } catch {
            // Keep the exported copy untouched.
          }
        }
      } catch {
        assertBound();
        throw new Error("Could not save a local copy; the recording was kept");
      } finally {
        await source.handle.close().catch(() => {});
      }
      assertBound();
      return { status: "saved" };
    } finally {
      saving = false;
    }
  }
  async function openLocal(id: string) {
    const source = NodePath.join(dir, `${id}.webm`);
    const constants = NodeFSP.constants;
    if (typeof constants.O_NOFOLLOW !== "number")
      throw new Error("Local recording copy unavailable");
    const initial = await NodeFSP.lstat(source).catch(() => undefined);
    if (!initial?.isFile() || initial.size <= 0 || initial.size > 512 * 1024 * 1024)
      throw new Error("Local recording copy unavailable");
    const handle = await NodeFSP.open(source, constants.O_RDONLY | constants.O_NOFOLLOW).catch(
      () => undefined,
    );
    if (!handle) throw new Error("Local recording copy unavailable");
    try {
      const stat = await handle.stat();
      if (
        !stat.isFile() ||
        stat.dev !== initial.dev ||
        stat.ino !== initial.ino ||
        stat.size !== initial.size
      )
        throw new Error("Local recording copy unavailable");
      return { handle, size: stat.size, mimeType: "video/webm", durationMs: captureDurationMs };
    } catch (error) {
      await handle.close();
      throw error;
    }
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
    if (mode === "guides-editor") {
      if (command === "regionGuides" && mode === "guides-editor") {
        const config = await featureConfigForEditor();
        const guides = object(config?.regionGuides) ? config?.regionGuides : undefined;
        return {
          rects: Array.isArray(guides?.rects) ? guides.rects : [],
          enabled: guides?.enabled !== false,
          alwaysVisible: guides?.alwaysVisible === true,
        };
      }
      if (command === "saveRegionGuides" && mode === "guides-editor" && object(payload)) {
        if (!options.settings) throw new Error("Settings are unavailable. Try reopening the app.");
        if (!Array.isArray(payload.rects) || payload.rects.length > 64)
          throw new Error("Invalid region guides");
        const rects = payload.rects
          .filter((rect) => object(rect))
          .map((rect) => ({
            id: String((rect as Record<string, unknown>).id ?? "").slice(0, 64),
            x: Number((rect as Record<string, unknown>).x),
            y: Number((rect as Record<string, unknown>).y),
            width: Number((rect as Record<string, unknown>).width),
            height: Number((rect as Record<string, unknown>).height),
          }))
          .filter(
            (rect) =>
              [rect.x, rect.y, rect.width, rect.height].every(
                (value) => Number.isFinite(value) && value >= 0 && value <= 1,
              ) &&
              rect.width > 0 &&
              rect.height > 0,
          );
        const owner = options.session();
        const currentConfig = (await options.settings.services.getFeatureConfig(owner)) as Record<
          string,
          unknown
        >;
        const previousGuides = object(currentConfig.regionGuides)
          ? (currentConfig.regionGuides as Record<string, unknown>)
          : {};
        await options.settings.services.setFeatureConfig(owner, {
          ...currentConfig,
          regionGuides: { ...previousGuides, rects },
        } as never);
        await reconcileGuides();
        // The editor closes itself once this save resolves (closeRegionGuideEditor); destroying the sender
        // inside its own invoke would leave that page's promise pending forever.
        return;
      }
      if (command === "closeRegionGuideEditor") {
        const editor = windows.get("guides-editor");
        if (editor && !editor.isDestroyed()) editor.destroy();
        windows.delete("guides-editor");
        return;
      }
      throw new Error("Recorder operation unavailable");
    }
    if (command === "bubble" && mode === "bubble") {
      const owner = windows.get(mode);
      const epoch = uploadEpoch;
      const result = await bubbleHost.handle(payload);
      if (object(payload) && payload.operation === "close") return result;
      if (disposed || epoch !== uploadEpoch || windows.get(mode) !== owner)
        throw new Error("Camera bubble closed");
      return result;
    }
    if (
      command === "overlayState" &&
      mode !== undefined &&
      ["controls", "countdown", "region", "guides", "border"].includes(mode)
    )
      return {
        ...JSON.parse(lastStatus),
        ...completionState,
        ...overlays.state(),
        // Orchestrator 11/6: the recording lifetime is observable, so it can be asserted end to end instead of
        // inferred from window visibility.
        lifetime: lifetime.state,
        visible: mode ? windows.get(mode)?.isVisible() === true : false,
      };
    if (
      command === "completeOverlay" &&
      (mode === "countdown" || mode === "region") &&
      object(payload)
    )
      return overlays.complete(mode, payload.result);
    // Source app.tsx 4517-4533 + record.tsx 3775-3798: a restart during the countdown cancels the
    // current attempt and starts a new one. The popover asks for the cancel so it can order its own
    // restart decision after this overlay resolves, instead of racing two messages.
    if (
      command === "control" &&
      mode === "popover" &&
      object(payload) &&
      payload.action === "cancel-countdown"
    ) {
      overlays.cancel();
      return;
    }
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
    if (
      command === "completion" &&
      mode === "controls" &&
      object(payload) &&
      Object.keys(payload).length === 1 &&
      ["dismiss", "copy", "open"].includes(String(payload.action))
    ) {
      if (payload.action === "dismiss") {
        windows.get("controls")?.destroy();
        windows.delete("controls");
        completionState = undefined;
        return;
      }
      if (!current() || !completed || completed.epoch !== uploadEpoch)
        throw new Error("No completed recording available");
      const link = completed;
      if (payload.action === "copy") await Electron.clipboard.writeText(link.url);
      else await Electron.shell.openExternal(link.url);
      if (!current() || completed !== link || link.epoch !== uploadEpoch)
        throw new Error("Recorder workspace changed");
      return;
    }
    if (mode === "settings" || mode === "sign-in") {
      const closing =
        command === "settingsNavigate" &&
        object(payload) &&
        Object.keys(payload).length === 1 &&
        payload.destination === "close";
      if (!settingsHost || !settingsCurrent()) {
        // The account behind this window changed, so it can never recover in place. Replace it with
        // whatever the current account needs (sign-in or the popover) instead of a dead-end error.
        closeSettingsScope();
        if (closing) return;
        void show().catch(options.onError);
        if (command === "settings") return { ok: false, code: "session_changed" };
        throw new Error("Recorder workspace changed");
      }
      if (closing) {
        windows.get(mode)?.destroy();
        windows.delete(mode);
        return;
      }
      if (
        command === "settingsResize" &&
        mode === "sign-in" &&
        object(payload) &&
        Object.keys(payload).length === 1 &&
        typeof payload.height === "number" &&
        Number.isFinite(payload.height)
      ) {
        const window = windows.get(mode);
        const area = Electron.screen.getDisplayNearestPoint(
          Electron.screen.getCursorScreenPoint(),
        ).workArea;
        window?.setSize(320, Math.max(100, Math.min(Math.ceil(payload.height), area.height)));
        return;
      }
      if (command === "settings") {
        try {
          return { ok: true, value: await settingsHost.dispatch(payload) };
        } catch (error) {
          // Source app.tsx:6224 surfaces the server's own sentence for a rejected sign-in or 2FA
          // attempt. SettingsError carries it only for those endpoints; everywhere else this stays
          // undefined so the renderer's own copy remains authoritative.
          return {
            ok: false,
            code: error instanceof SettingsError ? error.code : "operation_failed",
            message: error instanceof SettingsError ? error.serverMessage : undefined,
          };
        }
      }
      if (command === "settingsNavigate" && object(payload) && Object.keys(payload).length === 1) {
        if (payload.destination === "popover") {
          await show();
          windows.get(mode)?.destroy();
          return;
        }
        if (payload.destination === "settings-server" || payload.destination === "sign-in") {
          await openSettingsSurface(
            payload.destination === "sign-in" ? "sign-in" : "settings",
            payload.destination === "settings-server",
          );
          if (mode !== (payload.destination === "sign-in" ? "sign-in" : "settings"))
            windows.get(mode)?.destroy();
          return;
        }
      }
      throw new Error("Recorder operation unavailable");
    }
    if (mode !== "popover") throw new Error("Recorder operation unavailable");
    if (
      [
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
      ].includes(String(command))
    ) {
      if (!captureId || !object(payload) || payload.captureToken !== captureId)
        throw new Error("Recorder workspace changed");
      const { captureToken: _token, ...fields } = payload;
      payload = Object.keys(fields).length ? fields : undefined;
    }
    if (command === "show") return show();
    // Full-monitor "Preparing recording" overlay while a capture starts (source overlays/preparing.tsx).
    if (command === "showPreparing") return overlays.showPreparing();
    if (command === "hidePreparing") return overlays.hidePreparing();
    if (command === "countdown" || command === "selectRegion") {
      if (!current() || !captureIdentity)
        throw new Error("Recording workspace changed before capture");
      if (command === "countdown") lifetime.send("countdown");
      const result = await overlays.open(command === "countdown" ? "countdown" : "region");
      if (command === "selectRegion" && result === false && lifetime.state === "prepared")
        lifetime.send("idle");
      return result;
    }
    if (command === "cameraPreview" && object(payload) && typeof payload.enabled === "boolean") {
      if (active()) return;
      if (!payload.enabled) {
        destroyBubble();
        return;
      }
      if (!isPopoverVisible()) {
        destroyBubble();
        return;
      }
      const deviceId =
        typeof payload.cameraDeviceId === "string" && payload.cameraDeviceId.length <= 1024
          ? payload.cameraDeviceId || undefined
          : undefined;
      const existing = windows.get("bubble");
      if (existing && !existing.isDestroyed() && !loading.has("bubble")) {
        const previousDeviceId = bubbleCameraDeviceId;
        bubbleCameraDeviceId = deviceId;
        bubblePurpose = "preview";
        if (previousDeviceId !== deviceId)
          send("bubble", JSON.stringify({ cameraDeviceId: deviceId ?? "" }));
        existing.showInactive();
        return;
      }
      if (loading.has("bubble") && bubblePurpose === "preview") {
        bubbleCameraDeviceId = deviceId;
        const generation = bubbleGeneration;
        const bubble = await loading.get("bubble")?.catch(() => undefined);
        if (
          !disposed &&
          !active() &&
          generation === bubbleGeneration &&
          isPopoverVisible() &&
          bubble &&
          !bubble.isDestroyed() &&
          windows.get("bubble") === bubble
        ) {
          send("bubble", JSON.stringify({ cameraDeviceId: deviceId ?? "" }));
          bubble.showInactive();
        }
        return;
      }
      bubblePurpose = "preview";
      const generation = ++bubbleGeneration;
      let bubble: Electron.BrowserWindow;
      try {
        bubble = await windowFor("bubble", deviceId, undefined, "preview", generation);
      } catch (error) {
        if (error instanceof Error && error.message === "Camera preview is no longer active")
          return;
        throw error;
      }
      if (
        disposed ||
        active() ||
        generation !== bubbleGeneration ||
        bubble.isDestroyed() ||
        windows.get("bubble") !== bubble
      ) {
        if (!bubble.isDestroyed() && windows.get("bubble") !== bubble) bubble.destroy();
        return;
      }
      if (!isPopoverVisible()) {
        destroyBubble();
        return;
      }
      const area = captureDisplay().workArea;
      const bounds = bubble.getBounds();
      bubble.setPosition(area.x + 28, Math.max(area.y, area.y + area.height - bounds.height - 24));
      bubble.showInactive();
      return;
    }
    if (command === "prepare") {
      if (
        active() ||
        uploadInFlight ||
        (retainedCaptureIdentity && !current()) ||
        (spooled && !completed)
      )
        throw new Error("Finish or discard the pending recording before starting another");
      const epoch = ++uploadEpoch;
      cancelReconciliation();
      stopWatching();
      ownedSession = options.session();
      captureIdentity = undefined;
      retainedCaptureIdentity = undefined;
      captureId = NodeCrypto.randomUUID();
      spooled = false;
      liveCaptureAttempted = false;
      lastLiveHeartbeatAt = undefined;
      lastCaptureEndedAt = undefined;
      lastUnsavedUpload = undefined;
      completed = undefined;
      const owner = ownedSession;
      const changed = (_event: Electron.Event, cookie: Electron.Cookie) => {
        if (cookie.httpOnly) invalidate();
      };
      owner.cookies.on("changed", changed);
      stopWatching = () => owner.cookies.removeListener("changed", changed);
      const response = await owner.fetch(authSessionUrl, {
        credentials: "include",
        redirect: "error",
      });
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
      retainedCaptureIdentity = captureIdentity;
      lifetime.send("prepare");
      completionState = undefined;
      windows.get("controls")?.destroy();
      windows.delete("controls");
      lastStatus = JSON.stringify({ phase: "recording", elapsedMs: 0 });
      return { captureToken: captureId };
    }
    if (command === "permissions") return recorderPermissions(options.platform);
    if (command === "requestScreenPermission") return screenRecovery.request();
    if (command === "relaunchRecorderApp") {
      if (options.platform !== "darwin" || !options.relaunchApp)
        throw new Error("Quit and reopen Agent-Native to finish permission setup.");
      if (
        active() ||
        uploadInFlight ||
        completionState?.doneStage === "finishing" ||
        (liveCaptureAttempted && !spooled) ||
        (spooled && !completed)
      )
        throw new Error("Finish or discard the pending recording before reopening Agent-Native.");
      return options.relaunchApp();
    }
    if (command === "notifyFailure" && object(payload)) {
      const kind = String(payload.kind);
      if (kind !== "start" && kind !== "upload" && kind !== "save")
        return { status: "failed", reason: "invalid-request" };
      // Source suppresses the notice while the recorder popover is already on screen
      // (app.tsx 4415: recordingErrorVisibleRef.current.visible && view === "recorder").
      const popover = windows.get("popover");
      return notifyRecordingFailure({
        kind,
        id: typeof payload.id === "string" ? payload.id : "",
        localCopyVerified: payload.localCopyVerified === true,
        visible: !!popover && !popover.isDestroyed() && popover.isVisible(),
      });
    }
    // Source authStatus (app.tsx 1263): "unknown" | "authed" | "anon" | "unavailable".
    // The popover only needs the boolean: the source disables its start button while local
    // recording mode is off and the account is not signed in (app.tsx 4857).
    if (command === "authStatus") {
      try {
        const owner = options.session();
        const response = await owner.fetch(authSessionUrl, {
          credentials: "include",
          redirect: "error",
        });
        if (!response.ok) return { authed: false };
        const value: unknown = await response.json().catch(() => undefined);
        return {
          authed: object(value) && typeof value.email === "string" && !!value.email.trim(),
        };
      } catch {
        return { authed: false };
      }
    }
    // Source tray.rs:379 and the settings row both open the guide editor; the popover may too.
    if (command === "openRegionGuideEditor" && (mode === "popover" || mode === "settings")) {
      await openGuidesEditor();
      return;
    }
    if (command === "suggestedTitle") {
      // (handled below; the resolver keeps the OS lookup out of the command body so tests can stub it)
    }
    // Source lib/recording-title.ts + app.tsx:5266: the recorder names itself after the foreground window, so a
    // clip reads "Figma - Design file - 8 November 2026" instead of the fixed "Desktop recording" label. Any
    // failure (no accessibility access, no foreground window) returns null and the page keeps its default.
    if (command === "suggestedTitle") {
      try {
        const context = await (options.activeWindowContext ?? defaultActiveWindowContext)();
        if (!context) return null;
        const setup = object(payload) ? payload : {};
        const requestedMode = setup.mode;
        const mode =
          requestedMode === "camera" || requestedMode === "screen-camera"
            ? requestedMode
            : "screen";
        const displaySurface = setup.source === "window" ? "window" : "monitor";
        return buildCaptureTitle({
          appName: context.appName,
          windowTitle: context.windowTitle,
          displaySurface,
          mode,
        });
      } catch {
        return null;
      }
    }
    if (command === "featureConfig") {
      if (!options.settings) throw new Error("Settings are unavailable. Try reopening the app.");
      return options.settings.services.getFeatureConfig(options.session());
    }
    // Source app.tsx:1105/1120: the popover's Dictate hint names the configured voice
    // shortcut. The settings file lives beside the feature config in the state directory;
    // read it here rather than widening the SettingsServices contract.
    if (command === "preferences") {
      const preferences = await readStoredPreferences(options.stateDir);
      return {
        voiceShortcut:
          typeof preferences.voiceShortcut === "string" ? preferences.voiceShortcut : "fn",
        voiceCustomShortcut:
          typeof preferences.voiceCustomShortcut === "string"
            ? preferences.voiceCustomShortcut
            : "",
        isMac: options.platform === "darwin",
      };
    }
    // Source serverUrlForPendingUpload (app.tsx 564): recovery rows name the server the recorder
    // currently uploads to, not a fixed origin.
    if (command === "serverUrl") return serviceBaseUrl;
    // Source get-video-storage-status (app.tsx 596): the popover shows the storage-connection
    // banner while storage is not configured. A failed read is treated as not configured.
    if (command === "storageStatus") {
      const owner = options.session();
      const response = await owner.fetch(
        `${serviceBaseUrl}/_agent-native/actions/get-video-storage-status`,
        { credentials: "include", redirect: "error" },
      );
      if (!response.ok) return { configured: false };
      const value: unknown = await response.json().catch(() => undefined);
      return { configured: object(value) && value.configured === true };
    }
    // Source openVideoStorageSetup (app.tsx 4134) + buildVideoStorageSetupUrl (lib/recording-request.ts:65).
    if (command === "openStorageSetup") {
      await Electron.shell.openExternal(`${serviceBaseUrl}/record?connectStorage=1&force=true`);
      return;
    }
    if (command === "openPermission" && object(payload)) {
      if (options.platform === "darwin" && payload.pane === "screen") return screenRecovery.open();
      return openRecorderPermission(options.platform, payload.pane);
    }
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
      if (options.settings) return openSettingsSurface("settings");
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
      const permissionError = () =>
        new Error(
          "Screen recording permission required: open System Settings > Privacy & Security > Screen & System Audio Recording and enable Agent-Native, then restart it.",
        );
      if (options.platform === "darwin") {
        const status = Electron.systemPreferences.getMediaAccessStatus("screen");
        if (status === "denied" || status === "restricted") throw permissionError();
      }
      const sources = await Electron.desktopCapturer
        .getSources({
          types: [payload.kind as "screen" | "window"],
          thumbnailSize: { width: 0, height: 0 },
        })
        .catch((error: unknown) => {
          if (
            options.platform === "darwin" &&
            Electron.systemPreferences.getMediaAccessStatus("screen") !== "granted"
          )
            throw permissionError();
          throw error;
        });
      if (
        options.platform === "darwin" &&
        Electron.systemPreferences.getMediaAccessStatus("screen") !== "granted"
      )
        throw permissionError();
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
      if (lifetime.send("recording") === null) return;
      lastLiveHeartbeatAt = Date.now();
      const area = captureDisplay().workArea;
      const controls = await windowFor("controls");
      if (!current() || epoch !== uploadEpoch) {
        if (epoch === uploadEpoch) idle();
        throw new Error("Recording workspace changed");
      }
      if (!active() || controls.isDestroyed() || windows.get("controls") !== controls) return;
      controls.setPosition(area.x + Math.round((area.width - 193) / 2), area.y + area.height - 70);
      controls.showInactive();
      send("controls", lastStatus);
      // Source lib/recorder.ts showRegionGuidesForRecording + clips/mod.rs show_region_guides: outlines
      // from the feature config are drawn while a recording runs, and are capture-excluded so they never
      // reach the clip. The setting existed and nothing drew it.
      {
        const config = await featureConfigForEditor();
        if (!current() || epoch !== uploadEpoch) {
          if (epoch === uploadEpoch) idle();
          throw new Error("Recording workspace changed");
        }
        if (!active()) return;
        const guides = object(config?.regionGuides) ? config?.regionGuides : undefined;
        const rects = Array.isArray(guides?.rects) ? (guides.rects as never[]) : [];
        if (guides?.enabled !== false && rects.length > 0) await overlays.showGuides(rects);
      }
      if (!current() || epoch !== uploadEpoch) {
        if (epoch === uploadEpoch) idle();
        throw new Error("Recording workspace changed");
      }
      if (!active()) return;
      if (payload.region !== undefined) {
        if (!normalizedRegion(payload.region)) throw new Error("Invalid recording region");
        await overlays.showBorder(payload.region);
        if (!current() || epoch !== uploadEpoch) {
          if (epoch === uploadEpoch) idle();
          throw new Error("Recording workspace changed");
        }
        if (!active()) return;
      }
      if (payload.camera === true) {
        const deviceId =
          typeof payload.cameraDeviceId === "string" && payload.cameraDeviceId.length <= 1024
            ? payload.cameraDeviceId || undefined
            : undefined;
        if (loading.has("bubble") && bubblePurpose === "preview") destroyBubble();
        const existingBubble = windows.get("bubble");
        if (existingBubble && !existingBubble.isDestroyed() && !loading.has("bubble")) {
          const previousDeviceId = bubbleCameraDeviceId;
          bubbleCameraDeviceId = deviceId;
          bubblePurpose = "recording";
          if (previousDeviceId !== deviceId)
            send("bubble", JSON.stringify({ cameraDeviceId: deviceId ?? "" }));
          existingBubble.showInactive();
        } else {
          bubblePurpose = "recording";
          const generation = ++bubbleGeneration;
          const bubble = await windowFor("bubble", deviceId, undefined, "recording", generation);
          if (!current() || epoch !== uploadEpoch) {
            if (epoch === uploadEpoch) idle();
            throw new Error("Recording workspace changed");
          }
          if (!active() || bubble.isDestroyed() || windows.get("bubble") !== bubble) return;
          const bounds = bubble.getBounds();
          bubble.setPosition(
            area.x + 28,
            Math.max(area.y, area.y + area.height - bounds.height - 24),
          );
          bubble.showInactive();
        }
      } else {
        destroyBubble();
      }
      hidePopoverForRecording();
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
      // The page is the only thing that knows a recording was paused or resumed, so it drives those two events.
      if (payload.phase === "paused") lifetime.send("paused");
      if (payload.phase === "recording") lifetime.send("resumed");
      lastStatus = JSON.stringify({
        phase: payload.phase,
        elapsedMs: payload.elapsedMs,
        micLevel:
          typeof payload.micLevel === "number" && Number.isFinite(payload.micLevel)
            ? Math.max(0, Math.min(1, payload.micLevel))
            : 0,
      });
      send("controls", lastStatus);
      lastLiveHeartbeatAt = Date.now();
      watchStatusDeadman();
      options.onRecordingStatus?.({
        active: true,
        paused: payload.phase === "paused",
        elapsedMs: payload.elapsedMs,
      });
      return;
    }
    if (command === "captureEnded" && payload === undefined) {
      stopStatusDeadman();
      lastLiveHeartbeatAt = undefined;
      if (lifetime.active) {
        lifetime.send("finishing");
        lastCaptureEndedAt ??= Date.now();
      }
      return;
    }
    if (
      command === "finishing" &&
      object(payload) &&
      typeof payload.durationMs === "number" &&
      Number.isFinite(payload.durationMs) &&
      payload.durationMs >= 0
    ) {
      if (!current() || !captureIdentity) throw new Error("Recorder workspace changed");
      const epoch = uploadEpoch;
      lifetime.send("finishing");
      stopStatusDeadman();
      lastLiveHeartbeatAt = undefined;
      lastCaptureEndedAt ??= Date.now();
      overlays.clear();
      destroyBubble();
      completionState = {
        doneStage: "finishing",
        durationMs: payload.durationMs,
        savedLocally: false,
      };
      const controls = await windowFor("controls");
      if (!current()) throw new Error("Recorder workspace changed");
      if (
        epoch !== uploadEpoch ||
        lifetime.state !== "finishing" ||
        windows.get("controls") !== controls ||
        controls.isDestroyed()
      )
        return;
      controls.setSize(340, 79);
      controls.showInactive();
      publishCompletion();
      return;
    }
    if (command === "idle") {
      idle();
      await show();
      return;
    }
    // Source app.tsx 4504-4517 `reconnectSession`, which is what the SessionExpiredBanner's button calls: check the
    // shared session again, open the sign-in surface when it is still signed out, and otherwise return the recorder to
    // idle so the banner clears. The port used to answer that button with "idle", so it never re-checked anything.
    if (command === "reconnectSession") {
      // Source app.tsx 4504-4517 `reconnectSession`, which the SessionExpiredBanner's button calls. `show()` already
      // verifies the shared session on the way in (it opens sign-in on a signed-out answer and refuses a refused
      // workspace), so this is the same path `idle` takes - named for what the button means instead of repeating the
      // check a second time.
      idle();
      await show();
      return;
    }
    if (command === "pendingCaptureState" && payload === undefined)
      return { savedLocally: spooled };
    if (command === "releasePending" && payload === undefined) {
      if (!spooled || uploadInFlight) throw new Error("Local recording copy is not confirmed");
      releaseCapture();
      send("popover", "recovery-changed");
      return;
    }
    if (command === "discardPending") {
      if (uploadInFlight) throw new Error("An upload is already running");
      if (liveCaptureAttempted && !spooled) {
        if (!captureId || !retainedCaptureIdentity) throw new Error("Recording workspace changed");
        const id = captureId;
        const identity = retainedCaptureIdentity;
        const assertCurrent = () => {
          if (disposed || captureId !== id || retainedCaptureIdentity !== identity)
            throw new Error("Recording workspace changed");
        };
        await liveSpool.discard(id, identity, assertCurrent);
        assertCurrent();
        liveCaptureAttempted = false;
      }
      uploader.discardPending();
      liveCaptureAttempted = false;
      spooled = false;
      lastCaptureEndedAt = undefined;
      lastUnsavedUpload = undefined;
      captureId = undefined;
      retainedCaptureIdentity = captureIdentity;
      completed = undefined;
      completionState = undefined;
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
      if (!current() || !spooled || !captureId) throw new Error("Local recording copy unavailable");
      const epoch = uploadEpoch,
        id = captureId;
      const assert = () => {
        if (!current() || epoch !== uploadEpoch || captureId !== id || !spooled)
          throw new Error("Recorder workspace changed");
      };
      return copyRecording(assert, () => openLocal(id));
    }
    if (
      command === "recoveryCancel" &&
      object(payload) &&
      Object.keys(payload).length === 1 &&
      typeof payload.id === "string"
    ) {
      const bound = await recoveryIdentity();
      bound.assert();
      if (restoreOperation?.id !== payload.id) return { status: "not-running" };
      restoreOperation.controller.abort();
      return { status: "cancelled" };
    }
    if (command === "recoveryList" && payload === undefined) {
      try {
        const bound = await recoveryIdentity();
        // Source native_fullscreen_recording_clear_upload: an already-uploaded backup is dead weight, so the list a
        // person is about to see also drops those files. The capture in progress is never pruned.
        await recovery.pruneCompleted(bound.identity, captureId).catch(() => {});
        const entries = await recovery.list(bound.identity);
        bound.assert();
        return entries.filter((entry) => !(active() && entry.id === captureId));
      } catch (error) {
        if (error instanceof Error && error.message === "Recorder workspace changed") return [];
        throw error;
      }
    }
    if (
      (command === "recoveryOpenFolder" || command === "recoveryOpenLogs") &&
      object(payload) &&
      Object.keys(payload).length === 1 &&
      typeof payload.id === "string"
    ) {
      const bound = await recoveryIdentity();
      const file = await recovery.openExport(payload.id, bound.identity);
      let target = NodePath.join(dir, file.metadata.localFile);
      try {
        bound.assert();
        if (command === "recoveryOpenLogs") {
          target = NodePath.join(dir, `${file.metadata.id}.log`);
          const log = await NodeFSP.open(
            target,
            NodeFSP.constants.O_WRONLY |
              NodeFSP.constants.O_CREAT |
              NodeFSP.constants.O_APPEND |
              NodeFSP.constants.O_NOFOLLOW,
            0o600,
          );
          try {
            bound.assert();
            await log.writeFile(
              JSON.stringify({
                event: "recovery-inspected",
                phase: file.metadata.phase,
                at: DateTime.formatIso(DateTime.nowUnsafe()),
              }) + "\n",
            );
            await log.sync();
          } finally {
            await log.close();
          }
        }
        bound.assert();
        Electron.shell.showItemInFolder(target);
        return { status: "opened" };
      } finally {
        await file.handle.close();
      }
    }
    if (
      (command === "recoveryExport" || command === "recoveryRestore") &&
      object(payload) &&
      Object.keys(payload).length === 1 &&
      typeof payload.id === "string"
    ) {
      const bound = await recoveryIdentity();
      const id = payload.id;
      if (command === "recoveryExport")
        return copyRecording(bound.assert, async () => {
          const file = await recovery.openExport(id, bound.identity);
          try {
            bound.assert();
            return {
              handle: file.handle,
              size: file.size,
              mimeType: file.metadata.mimeType,
              durationMs: file.metadata.durationMs,
            };
          } catch (error) {
            await file.handle.close();
            throw error;
          }
        });
      if (uploadInFlight) throw new Error("An upload is already running");
      uploadInFlight = true;
      const controller = new AbortController();
      const operation = { id, controller };
      restoreOperation = operation;
      const assertRestore = () => {
        bound.assert();
        if (controller.signal.aborted) throw new Error("Recovery cancelled");
      };
      try {
        const file = await recovery.openExport(id, bound.identity);
        try {
          assertRestore();
          const capture = file.metadata.localFile.slice(0, -5);
          return await spool.withCaptureLock(capture, async () => {
            assertRestore();
            const row = await spool.read(id, bound.identity);
            assertRestore();
            const saved = row.checkpoint;
            if (!saved) return { status: "needs-local-export" };
            if (saved.state === "refused") return { status: "stopped" };
            const bytes = await file.handle.readFile();
            assertRestore();
            if (bytes.byteLength !== file.size) return { status: "needs-local-export" };
            const input: ClipUploadInput = {
              bytes: Uint8Array.from(bytes).buffer,
              mimeType: saved.mimeType,
              durationMs: saved.durationMs,
              ...(saved.operationId === undefined ? {} : { operationId: saved.operationId }),
              ...(saved.title === undefined ? {} : { title: saved.title }),
              ...(saved.hasCamera === undefined ? {} : { hasCamera: saved.hasCamera }),
              ...(saved.hasAudio === undefined ? {} : { hasAudio: saved.hasAudio }),
              ...(saved.width === undefined ? {} : { width: saved.width }),
              ...(saved.height === undefined ? {} : { height: saved.height }),
            };
            const restored = createClipUpload({
              serviceBaseUrl,
              session: () => bound.owner,
              signal: controller.signal,
              isCurrent: () => {
                try {
                  assertRestore();
                  return true;
                } catch {
                  return false;
                }
              },
              expectedIdentity: () => bound.identity,
              open: (recordingId) => {
                assertRestore();
                options.openClip(recordingId);
              },
              save: async () => {
                throw new Error("Recovery cannot create a recording");
              },
              checkpoint: async (value) => {
                assertRestore();
                await spool.checkpoint(capture, value, assertRestore);
              },
            });
            return restored.restore(input, saved);
          });
        } finally {
          await file.handle.close();
        }
      } finally {
        uploadInFlight = false;
        if (restoreOperation === operation) restoreOperation = undefined;
        send("popover", "recovery-changed");
      }
    }
    if (command === "close") {
      if (!active()) {
        overlays.cancel();
        if (lifetime.state === "prepared" || lifetime.state === "countdown") lifetime.send("idle");
      }
      dismissPopover();
      return;
    }
    if (
      command === "appendCapture" &&
      object(payload) &&
      payload.bytes instanceof ArrayBuffer &&
      typeof payload.sequence === "number" &&
      typeof payload.mimeType === "string" &&
      typeof payload.durationMs === "number"
    ) {
      if (!captureId || !retainedCaptureIdentity || uploadInFlight)
        throw new Error("Recording capture unavailable");
      const id = captureId;
      const identity = retainedCaptureIdentity;
      const assertLocal = () => {
        if (disposed || captureId !== id || retainedCaptureIdentity !== identity)
          throw new Error("Recording workspace changed");
      };
      liveCaptureAttempted = true;
      if (Number.isFinite(payload.durationMs)) captureDurationMs = payload.durationMs;
      return liveSpool.append(
        {
          captureId: id,
          identity,
          sequence: payload.sequence,
          bytes: payload.bytes,
          mimeType: payload.mimeType,
          durationMs: payload.durationMs,
          title: normalizeTitle(payload.title) ?? "Desktop recording",
          savedAt: DateTime.formatIso(DateTime.nowUnsafe()),
        },
        assertLocal,
      );
    }
    if (command === "discardCapture" && payload === undefined) {
      if (liveCaptureAttempted && captureId && retainedCaptureIdentity) {
        const id = captureId;
        const identity = retainedCaptureIdentity;
        await liveSpool.discard(id, identity, () => {
          if (disposed || captureId !== id || retainedCaptureIdentity !== identity)
            throw new Error("Recording workspace changed");
        });
        if (disposed || captureId !== id || retainedCaptureIdentity !== identity)
          throw new Error("Recording workspace changed");
        liveCaptureAttempted = false;
        lastCaptureEndedAt = undefined;
        lastUnsavedUpload = undefined;
        if (!spooled && completionState?.doneStage === "finishing") completionState = undefined;
      }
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
      if (Number.isFinite(payload.durationMs) && payload.durationMs > 0)
        captureDurationMs = payload.durationMs;
      if (!retainedCaptureIdentity) throw new Error("Recording workspace changed");
      if (uploadInFlight) throw new Error("An upload is already running");
      const epoch = uploadEpoch;
      if (!captureId) captureId = NodeCrypto.randomUUID();
      const snapshotId = captureId;
      const identity = retainedCaptureIdentity;
      const localAssert = () => {
        if (disposed || captureId !== snapshotId || retainedCaptureIdentity !== identity)
          throw new Error("Recording workspace changed");
      };
      const input: ClipUploadInput = {
        operationId: snapshotId,
        bytes: payload.bytes,
        mimeType: payload.mimeType,
        durationMs: payload.durationMs,
        hasCamera: payload.hasCamera === true,
        hasAudio: payload.hasAudio === true,
        ...(typeof payload.width === "number" ? { width: payload.width } : {}),
        ...(typeof payload.height === "number" ? { height: payload.height } : {}),
        ...(title === undefined ? {} : { title }),
        ...(typeof payload.titleSource === "string" ? { titleSource: payload.titleSource } : {}),
        ...(typeof payload.sourceAppName === "string"
          ? { sourceAppName: payload.sourceAppName }
          : {}),
        ...(typeof payload.sourceWindowTitle === "string"
          ? { sourceWindowTitle: payload.sourceWindowTitle }
          : {}),
      };
      uploadInFlight = true;
      lastCaptureEndedAt ??= Date.now();
      const unsavedCandidate = spooled
        ? undefined
        : {
            captureId: snapshotId,
            identity,
            bytes: input.bytes,
            mimeType: input.mimeType,
            durationMs: input.durationMs,
            title: title ?? "Desktop recording",
          };
      try {
        if (!completionState) {
          idle();
          const window = await windowFor("popover");
          popoverOpen = true;
          window.showInactive();
        } else {
          lifetime.send("uploading");
          completionState = { ...completionState, doneStage: "uploading" };
          publishCompletion();
        }
        return await spool.withCaptureLock(snapshotId, async () => {
          if (!spooled) {
            if (liveCaptureAttempted) {
              await liveSpool.finalize(
                {
                  captureId: snapshotId,
                  identity,
                  bytes: input.bytes,
                  mimeType: input.mimeType,
                  durationMs: input.durationMs,
                  title: title ?? "Desktop recording",
                },
                localAssert,
              );
            } else
              await spool.createCapture(
                {
                  captureId: snapshotId,
                  identity,
                  bytes: payload.bytes as ArrayBuffer,
                  mimeType: payload.mimeType as string,
                  durationMs: payload.durationMs as number,
                  title: title ?? "Desktop recording",
                  savedAt: DateTime.formatIso(DateTime.nowUnsafe()),
                },
                localAssert,
              );
            spooled = true;
            lastCaptureEndedAt = undefined;
            lastUnsavedUpload = undefined;
            if (completionState) {
              completionState = { ...completionState, savedLocally: true };
              publishCompletion();
            }
          }
          assertCapture(snapshotId, identity);
          const result = await uploader.upload(input);
          if (disposed || epoch !== uploadEpoch) throw new Error("Recorder workspace changed");
          completed = { id: result.id, url: result.url, epoch };
          if (completionState) {
            lifetime.send("complete");
            completionState = { ...completionState, doneStage: "uploaded", viewUrl: result.url };
            windows.get("controls")?.setSize(340, 161);
            publishCompletion();
          }
          // Source app.tsx:3814-3816: after a successful upload the share link is copied to the
          // clipboard automatically (notify: false), so the user can paste it right away. A failed
          // copy is not an error here; the completion card still shows the URL with a Copy action.
          try {
            await Electron.clipboard.writeText(result.url);
          } catch {}
          return result;
        });
      } catch (error) {
        if (!spooled && !disposed && epoch === uploadEpoch && unsavedCandidate) {
          lastUnsavedUpload = unsavedCandidate;
        }
        if (completionState && epoch === uploadEpoch) {
          lifetime.send("failed");
          completionState = { ...completionState, doneStage: "failed" };
          publishCompletion();
        }
        throw error;
      } finally {
        uploadInFlight = false;
        send("popover", "recovery-changed");
      }
    }
    throw new Error("Invalid recorder operation");
  };
  Electron.ipcMain.handle(channel, handler);
  // Source shortcuts.rs + app.tsx set_custom_shortcuts: registered at launch, not only after Settings
  // opens. Start/stop stops a live recording, else opens the recorder; popover has no source default.
  const startupShortcuts = recordingShortcuts(
    await readStoredPreferences(options.stateDir).catch(() => ({})),
  );
  function recordShortcutAction() {
    if (active()) {
      send("controls", "stop");
      return;
    }
    void show().catch(options.onError);
  }
  // Source app.tsx 4517-4533 cancelStart: before capture has begun the cancel accelerator aborts the
  // start attempt (countdown or region) - nothing is recorded yet, so it must not ask to discard.
  function cancelRecordingAction() {
    if (active()) {
      send("controls", "confirm-delete");
      return;
    }
    overlays.cancel();
  }
  function pauseRecordingAction() {
    if (active()) send("popover", "toggle-pause");
  }
  // Source record.tsx 3775-3798: a restart during the countdown cancels that attempt and starts a new
  // one with the same options; once a recording runs it goes through the confirmed restart instead.
  function restartRecordingAction() {
    if (active()) {
      send("controls", "confirm-restart");
      return;
    }
    send("popover", "restart-countdown");
  }
  // Restart has no settings row in the source, so it is registered with its default only.
  type ShortcutPreference =
    | "recordShortcut"
    | "popoverShortcut"
    | "pauseShortcut"
    | "restartShortcut"
    | "cancelShortcut";
  const openPopoverAction = () => void show().catch(options.onError);
  const shortcutActions: Record<ShortcutPreference, () => void> = {
    recordShortcut: recordShortcutAction,
    popoverShortcut: openPopoverAction,
    pauseShortcut: pauseRecordingAction,
    restartShortcut: restartRecordingAction,
    cancelShortcut: cancelRecordingAction,
  };
  const shortcutDefaults: Record<ShortcutPreference, string | null> = {
    recordShortcut: DEFAULT_RECORDING_SHORTCUTS.record,
    popoverShortcut: null,
    pauseShortcut: DEFAULT_RECORDING_SHORTCUTS.pause,
    restartShortcut: DEFAULT_RECORDING_SHORTCUTS.restart,
    cancelShortcut: DEFAULT_RECORDING_SHORTCUTS.cancel,
  };
  const shortcutAccelerators: Record<ShortcutPreference, string | null> = {
    recordShortcut: startupShortcuts.record,
    popoverShortcut: startupShortcuts.popover,
    pauseShortcut: startupShortcuts.pause,
    restartShortcut: startupShortcuts.restart,
    cancelShortcut: startupShortcuts.cancel,
  };
  const persistentShortcuts = new Map<ShortcutPreference, string>();
  let shortcutConflictReported = false;
  function registerPersistentShortcut(
    key: ShortcutPreference,
    accelerator: string | null,
    action: () => void,
  ) {
    if (!accelerator) return true;
    const conflict = () => {
      if (!shortcutConflictReported) options.onError(new Error("Clips shortcut is already in use"));
      shortcutConflictReported = true;
    };
    if (Electron.globalShortcut.isRegistered(accelerator)) {
      conflict();
      return false;
    }
    if (Electron.globalShortcut.register(accelerator, action)) {
      persistentShortcuts.set(key, accelerator);
      return true;
    }
    conflict();
    return false;
  }
  function releasePersistentShortcut(key: ShortcutPreference) {
    const accelerator = persistentShortcuts.get(key);
    if (!accelerator) return;
    Electron.globalShortcut.unregister(accelerator);
    persistentShortcuts.delete(key);
  }
  for (const key of Object.keys(shortcutActions) as ShortcutPreference[])
    registerPersistentShortcut(key, shortcutAccelerators[key], shortcutActions[key]);
  const shortcutRevisions = new Map<ShortcutPreference, number>();
  function shortcutPreferenceSaved(key: string, value: string, savedPrevious?: string) {
    if (!(key in shortcutActions) || disposed) throw new SettingsError("session_changed");
    const preference = key as ShortcutPreference;
    const previous = persistentShortcuts.get(preference);
    const next = value || shortcutDefaults[preference];
    const rollbackValue =
      savedPrevious === undefined ? previous : savedPrevious || shortcutDefaults[preference];
    const unchanged = previous === next || (!previous && !next);
    if (unchanged && rollbackValue === previous) return;
    if (!unchanged && value && Electron.globalShortcut.isRegistered(value))
      throw new SettingsError("invalid");
    if (!unchanged) releasePersistentShortcut(preference);
    try {
      if (
        !unchanged &&
        next &&
        (value || !Electron.globalShortcut.isRegistered(next)) &&
        !registerPersistentShortcut(preference, next, shortcutActions[preference])
      )
        throw new SettingsError("operation_failed");
    } catch (error) {
      if (previous) registerPersistentShortcut(preference, previous, shortcutActions[preference]);
      throw error;
    }
    const revision = (shortcutRevisions.get(preference) ?? 0) + 1;
    shortcutRevisions.set(preference, revision);
    return () => {
      if (disposed || shortcutRevisions.get(preference) !== revision) return;
      shortcutRevisions.set(preference, revision + 1);
      releasePersistentShortcut(preference);
      if (rollbackValue)
        registerPersistentShortcut(preference, rollbackValue, shortcutActions[preference]);
    };
  }
  function releaseCapture() {
    if (uploadInFlight) return;
    uploader.discardPending();
    captureId = undefined;
    retainedCaptureIdentity = undefined;
    spooled = false;
    liveCaptureAttempted = false;
    lastLiveHeartbeatAt = undefined;
    lastCaptureEndedAt = undefined;
    lastUnsavedUpload = undefined;
    send("popover", "release-capture");
  }
  function cancelReconciliation() {
    reconcilingSession?.cancel();
    reconcilingSession = undefined;
  }
  function invalidate() {
    const retainingActiveCapture = active() || uploadInFlight || (liveCaptureAttempted && !spooled);
    stopWatching();
    stopWatching = () => {};
    restoreOperation?.controller.abort();
    uploadEpoch++;
    cancelReconciliation();
    closeSettingsScope();
    captureIdentity = undefined;
    completed = undefined;
    send("popover", "revoke");
    idle();
    ownedSession = undefined;
    completionState = undefined;
    if (!retainingActiveCapture) releaseCapture();
  }
  // Adopt a replacement only after verifying its account and workspace. Existing in-flight
  // writes retain their original session and remain fenced if their outcome is uncertain.
  let reconcilingSession: { session: Electron.Session; epoch: number; cancel(): void } | undefined;
  async function adoptReconciledSession(next: Electron.Session, identity: string) {
    if (reconcilingSession?.epoch === uploadEpoch) {
      if (reconcilingSession.session !== next) invalidate();
      return;
    }
    const epoch = uploadEpoch;
    const controller = new AbortController();
    // Watch before the auth request: its response must not outlive a cookie change.
    const changedDuringCheck = (_event: Electron.Event, cookie: Electron.Cookie) => {
      if (cookie.httpOnly && !disposed && uploadEpoch === epoch) invalidate();
    };
    const operation = {
      session: next,
      epoch,
      cancel() {
        controller.abort();
        next.cookies.removeListener("changed", changedDuringCheck);
      },
    };
    reconcilingSession = operation;
    next.cookies.on("changed", changedDuringCheck);
    try {
      let value: unknown;
      try {
        const response = await next.fetch(authSessionUrl, {
          credentials: "include",
          redirect: "error",
          signal: controller.signal,
        });
        value = await response.json().catch(() => undefined);
        if (!response.ok) throw new Error("unauthenticated");
      } catch {
        if (!disposed && epoch === uploadEpoch) invalidate();
        return;
      }
      if (disposed || epoch !== uploadEpoch) return;
      try {
        if (options.session() !== next) {
          invalidate();
          return;
        }
      } catch {
        invalidate();
        return;
      }
      const refused =
        object(value) &&
        (value.approvalRequired === true ||
          value.approved === false ||
          ["refused", "denied", "approval_required", "approval-required"].includes(
            String(value.status),
          ) ||
          [value.error, value.errorCode].some(
            (reason) => typeof reason === "string" && /refused|denied|approval/i.test(reason),
          ));
      const matches =
        !refused &&
        object(value) &&
        typeof value.email === "string" &&
        JSON.stringify([
          value.email.trim().toLowerCase(),
          value.userId ?? value.authUserId ?? null,
          value.orgId ?? null,
        ]) === identity;
      if (!matches) {
        invalidate();
        return;
      }
      if (ownedSession === next) return;
      stopWatching();
      ownedSession = next;
      const owner = next;
      const changed = (_event: Electron.Event, cookie: Electron.Cookie) => {
        if (cookie.httpOnly) invalidate();
      };
      owner.cookies.on("changed", changed);
      stopWatching = () => owner.cookies.removeListener("changed", changed);
    } finally {
      next.cookies.removeListener("changed", changedDuringCheck);
      if (reconcilingSession === operation) reconcilingSession = undefined;
    }
  }
  return {
    show,
    /** Source tray.rs `toggle_popover`: the menu-bar icon hides the popover when it is already up. */
    toggle() {
      const window = windows.get("popover");
      if (window && !window.isDestroyed() && window.isVisible()) {
        if (!active()) {
          overlays.cancel();
          if (lifetime.state === "prepared" || lifetime.state === "countdown")
            lifetime.send("idle");
        }
        dismissPopover();
        return;
      }
      void show().catch(options.onError);
    },
    /**
     * What the Clips menu-bar menu needs (src-tauri/src/tray.rs `build_menu_with_meetings`): whether a recording is
     * running, which decides the stop item's label and enabled state. This desktop build has no meetings section inside
     * Clips, so that flag is always false.
     */
    menuState() {
      return { recordingActive: active(), meetingActive: false };
    },
    /** The menu's stop item: source emits `clips:recorder-stop`, which is this same controls-surface stop. */
    stopFromMenu() {
      if (active()) send("controls", "stop");
    },
    /** Source tray.rs 270-278: the check item reads `feature_config.region_guides.always_visible`. */
    async regionGuidesVisible() {
      const config = await featureConfigForEditor();
      const guides = object(config?.regionGuides) ? config?.regionGuides : undefined;
      return guides?.alwaysVisible === true;
    },
    /**
     * Source tray.rs 363-385 `toggle-region-guides`: flip `always_visible`, open the guide editor when nothing is defined
     * yet, save through the feature-config service and re-run the guides reconcile - the same path the settings window's
     * toggle takes.
     */
    async toggleRegionGuides(): Promise<boolean> {
      if (!options.settings) throw new Error("Settings are unavailable. Try reopening the app.");
      const owner = options.session();
      const config = (await featureConfigForEditor()) ?? {};
      const guides = object(config?.regionGuides) ? config.regionGuides : {};
      const next = !(guides?.alwaysVisible === true);
      const rects = Array.isArray(guides?.rects) ? guides.rects : [];
      if (next && rects.length === 0) await openGuidesEditor();
      await options.settings.services.setFeatureConfig(owner, {
        ...config,
        regionGuides: { ...guides, enabled: true, alwaysVisible: next },
      } as never);
      await reconcileGuides();
      return next;
    },
    /** Source tray.rs 389-396: toggle the popover webview's devtools. */
    toggleDevTools() {
      const window = windows.get("popover");
      if (!window || window.isDestroyed()) return;
      if (window.webContents.isDevToolsOpened()) window.webContents.closeDevTools();
      else window.webContents.openDevTools({ mode: "detach" });
    },
    reconcileSession() {
      if (ownedSession && current()) return;
      let next: Electron.Session | undefined;
      try {
        next = options.session();
      } catch {
        next = undefined;
      }
      if (!next) {
        invalidate();
        return;
      }
      const identity = captureIdentity ?? retainedCaptureIdentity;
      if (ownedSession && identity) {
        // The session endpoint may omit either identifier when workspace resolution fails.
        // An email alone cannot establish that a replacement has the same workspace.
        const parts: unknown = JSON.parse(identity);
        if (
          !Array.isArray(parts) ||
          typeof parts[1] !== "string" ||
          !parts[1].trim() ||
          typeof parts[2] !== "string" ||
          !parts[2].trim()
        ) {
          invalidate();
          return;
        }
        return adoptReconciledSession(next, identity);
      }
      invalidate();
    },
    invalidate,
    async flushUnpersistedForQuit() {
      const staleLive =
        lifetime.active &&
        captureId !== undefined &&
        !spooled &&
        completed === undefined &&
        lastLiveHeartbeatAt !== undefined &&
        Date.now() - lastLiveHeartbeatAt >= LIVE_STATUS_STALE_MS;
      if (disposed || (!hasInMemoryOnlyData() && !staleLive)) return;
      const pending = lastUnsavedUpload;
      if (!pending || spooled || pending.captureId !== captureId) {
        options.onError(
          new Error("Clips recording remained only in memory before update restart."),
        );
        return;
      }
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const assertLocal = () => {
        if (timedOut) throw new Error("Timed out writing recording to disk");
        if (
          disposed ||
          captureId !== pending.captureId ||
          retainedCaptureIdentity !== pending.identity
        )
          throw new Error("Recording workspace changed");
      };
      const atomicWrite = async (targetPath: string, data: Uint8Array | string) => {
        const stat = await NodeFSP.lstat(dir);
        if (!stat.isDirectory() || stat.isSymbolicLink())
          throw new Error("Recording directory unavailable");
        assertLocal();
        const tmpPath = NodePath.join(dir, `.${NodeCrypto.randomUUID()}.tmp`);
        const flags =
          NodeFSP.constants.O_CREAT |
          NodeFSP.constants.O_EXCL |
          NodeFSP.constants.O_WRONLY |
          (NodeFSP.constants.O_NOFOLLOW ?? 0);
        const handle = await NodeFSP.open(tmpPath, flags, 0o600);
        let renamed = false;
        try {
          assertLocal();
          await handle.writeFile(data);
          await handle.sync();
          await handle.close();
          assertLocal();
          await NodeFSP.rename(tmpPath, targetPath);
          renamed = true;
        } finally {
          await handle.close().catch(() => {});
          if (!renamed) await NodeFSP.unlink(tmpPath).catch(() => {});
        }
      };
      const flushWork = spool.withCaptureLock(pending.captureId, async () => {
        if (spooled) return;
        const webmPath = NodePath.join(dir, `${pending.captureId}.webm`);
        const metaPath = NodePath.join(dir, `${pending.captureId}.json`);
        await atomicWrite(webmPath, new Uint8Array(pending.bytes));
        await atomicWrite(
          metaPath,
          JSON.stringify({
            id: pending.captureId,
            localFile: `${pending.captureId}.webm`,
            captureIdentity: pending.identity,
            bytes: pending.bytes.byteLength,
            mimeType: pending.mimeType,
            durationMs: pending.durationMs,
            title: pending.title,
            savedAt: DateTime.formatIso(DateTime.nowUnsafe()),
            phase: "saved",
          }),
        );
        spooled = true;
        lastCaptureEndedAt = undefined;
        lastUnsavedUpload = undefined;
      });
      // Prevent unhandled rejection if a timed-out write later settles with an error.
      void flushWork.catch(() => {});
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error("Timed out writing recording to disk"));
        }, FLUSH_QUIT_TIMEOUT_MS);
      });
      try {
        await Promise.race([flushWork, timeout]);
      } catch (error) {
        options.onError(
          new Error(
            `Could not persist in-memory Clips recording before update restart: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      untrackRecording();
      stopStatusDeadman();
      lastLiveHeartbeatAt = undefined;
      lastCaptureEndedAt = undefined;
      lastUnsavedUpload = undefined;
      popoverOpen = false;
      screenRecovery.close();
      cancelReconciliation();
      closeSettingsScope();
      restoreOperation?.controller.abort();
      completed = undefined;
      stopWatching();
      overlays.clear();
      bubbleHost.stop();
      for (const accelerator of persistentShortcuts.values())
        Electron.globalShortcut.unregister(accelerator);
      persistentShortcuts.clear();
      Electron.ipcMain.removeHandler(channel);
      captureSession.setDisplayMediaRequestHandler(null);
      captureSession.setPermissionCheckHandler(null);
      captureSession.setPermissionRequestHandler(null);
      for (const window of windows.values()) if (!window.isDestroyed()) window.destroy();
      windows.clear();
    },
  };
}
