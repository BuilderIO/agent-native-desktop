import { createWorkspaceBridge } from "@agent-native/shell/workspaceBridge";
import type {
  DesktopBridge,
  DesktopPreviewAnnotationVoiceEvent,
  DesktopPreviewFindResultEvent,
  DesktopPreviewOpenLinkEvent,
  DesktopPreviewPointerEvent,
  DesktopPreviewRecordingInputEvent,
  DesktopPreviewTabState,
  DesktopSnapShotEvent,
} from "@t3tools/contracts/ipc";
import { exposeClerkBridge } from "@clerk/electron/preload";
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";

import { supportsT3Guest } from "@agent-native/shell/t3Guest";
import { isLocalWebId, supportsImmich, type LocalWebId } from "@t3tools/shared/localWebApps";
import * as IpcChannels from "./ipc/channels.ts";
import { mergeLegacyLocalStorage } from "./legacyLocalStorageMerge.ts";

declare const __T3CODE_BUILD_CONNECT_CONFIG__: NonNullable<DesktopBridge["connectConfig"]> | null;

const SNAP_SHOT_EVENT_TYPES = new Set([
  "requested",
  "started",
  "ready",
  "failed",
  "shortcut-changed",
]);
function isSnapShotEvent(value: unknown): value is DesktopSnapShotEvent {
  if (typeof value !== "object" || value === null) return false;
  const { type, id } = value as { type?: unknown; id?: unknown };
  return (
    typeof type === "string" &&
    SNAP_SHOT_EVENT_TYPES.has(type) &&
    (id === undefined || typeof id === "string")
  );
}

exposeClerkBridge({ passkeys: true });

if (process.isMainFrame && process.argv.includes(`--launcher-url=${location.origin}/`)) {
  const enabledByDefault =
    process.argv.includes("--launcher-mode=default") ||
    process.argv.includes("--launcher-mode=preview");
  const t3ShortcutSupported = process.argv.includes("--launcher-t3-shortcut");
  if (t3ShortcutSupported) {
    // The launcher is always on in this window. A saved "0" from the removed Labs switch is ignored.
    const report = () =>
      void ipcRenderer.invoke(IpcChannels.LAUNCHER_SOURCE_CHANNEL, {
        action: "shortcutPreference",
        enabled: true,
      });
    window.addEventListener("DOMContentLoaded", report, { once: true });
    ipcRenderer.on(IpcChannels.LAUNCHER_SOURCE_CHANNEL, report);
  }
  function invokeLauncher(channel: string, payload: unknown) {
    const operation =
      channel === IpcChannels.LAUNCHER_SOURCE_CHANNEL
        ? (payload as { action?: string; rect?: unknown })
        : undefined;
    if (
      operation?.action === "shortcutPreference" ||
      ((operation?.action === "shortcut" ||
        operation?.action === "desktopShortcut" ||
        operation?.action === "macAppPin" ||
        operation?.action === "macAppStatus" ||
        operation?.action === "macAppInstall" ||
        operation?.action === "macAppRemove" ||
        operation?.action === "standaloneStatus" ||
        operation?.action === "standaloneInstall" ||
        operation?.action === "standaloneOpen") &&
        !t3ShortcutSupported)
    )
      return Promise.reject(new Error("The T3 shortcut is not available here."));
    return ipcRenderer.invoke(channel, payload);
  }
  let prepareSequence = 0;
  contextBridge.exposeInMainWorld("launcherPackages", {
    cutout: (request: unknown) => invokeLauncher(IpcChannels.LAUNCHER_CUTOUT_CHANNEL, request),
    enabledByDefault,
    t3ShortcutSupported,
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Electron exposes client architecture only in the sandboxed preload.
    appleSiliconSupported: process.platform === "darwin" && process.arch === "arm64",
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Electron exposes client architecture only in the sandboxed preload.
    t3Supported: supportsT3Guest(process.platform, process.arch),
    // oxlint-disable-next-line t3code/no-global-process-runtime -- The sandboxed renderer needs the launcher's native tool capability.
    windowsSupported: process.platform === "win32",
    // oxlint-disable-next-line t3code/no-global-process-runtime -- The sandboxed renderer needs the launcher's native tool capability.
    macToolsSupported: process.platform === "darwin" && ["arm64", "x64"].includes(process.arch),
    // oxlint-disable-next-line t3code/no-global-process-runtime -- The sandboxed renderer needs the Immich platform capability.
    immichSupported: supportsImmich(process.platform, process.arch),
    source: async (request: unknown, onPreparing?: () => void, verifyTarget?: () => boolean) => {
      if (
        request &&
        typeof request === "object" &&
        "action" in request &&
        request.action === "setAppSetting" &&
        "id" in request &&
        request.id === "hex"
      ) {
        if (typeof verifyTarget !== "function" || !verifyTarget()) return { applied: false };
        const requestId = `${performance.timeOrigin}:${++prepareSequence}`;
        const verify = (event: Electron.IpcRendererEvent, id: unknown) => {
          if (id !== requestId) return;
          const port = event.ports[0];
          if (!port) return;
          try {
            port.postMessage(verifyTarget() === true);
          } catch {
            // A closed or replaced renderer must not authorize the pending change.
          } finally {
            port.close();
          }
        };
        ipcRenderer.on(IpcChannels.LAUNCHER_SETTING_TARGET_CHANNEL, verify);
        try {
          return await invokeLauncher(IpcChannels.LAUNCHER_SOURCE_CHANNEL, {
            ...request,
            requestId,
          });
        } finally {
          ipcRenderer.removeListener(IpcChannels.LAUNCHER_SETTING_TARGET_CHANNEL, verify);
        }
      }
      if (
        typeof onPreparing !== "function" ||
        !request ||
        typeof request !== "object" ||
        !("action" in request) ||
        (request.action !== "prepare" && request.action !== "editorPrepare")
      )
        return invokeLauncher(IpcChannels.LAUNCHER_SOURCE_CHANNEL, request);
      // The same window can reload while an earlier source request is pending.
      const requestId = `${performance.timeOrigin}:${++prepareSequence}`;
      const report = (_event: Electron.IpcRendererEvent, id: unknown) => {
        if (id === requestId) onPreparing();
      };
      ipcRenderer.on(IpcChannels.LAUNCHER_SOURCE_PREPARING_CHANNEL, report);
      try {
        return await invokeLauncher(IpcChannels.LAUNCHER_SOURCE_CHANNEL, { ...request, requestId });
      } finally {
        ipcRenderer.removeListener(IpcChannels.LAUNCHER_SOURCE_PREPARING_CHANNEL, report);
      }
    },
    onPhoneEdit: (listener: (input: unknown) => Promise<string | undefined>) => {
      const handler = (event: Electron.IpcRendererEvent, input: unknown) => {
        const port = event.ports[0];
        if (!port) return;
        void Promise.resolve()
          .then(() => listener(input))
          .then(
            (threadId) => port.postMessage(threadId),
            () => port.postMessage(undefined),
          )
          .finally(() => port.close());
      };
      ipcRenderer.on(IpcChannels.LAUNCHER_PHONE_EDIT_CHANNEL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.LAUNCHER_PHONE_EDIT_CHANNEL, handler);
    },
    onControl: (listener: (request: unknown) => unknown) => {
      const handler = (event: Electron.IpcRendererEvent, request: unknown) => {
        const port = event.ports[0];
        if (!port) return;
        try {
          port.postMessage(listener(request));
        } finally {
          port.close();
        }
      };
      ipcRenderer.on(IpcChannels.LAUNCHER_CONTROL_CHANNEL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.LAUNCHER_CONTROL_CHANNEL, handler);
    },
    onAppTabStopped: (listener: (id: string, feedback?: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, id: unknown, feedback?: unknown) => {
        if (id === "plannotator" || id === "code-server")
          listener(id, typeof feedback === "string" ? feedback : undefined);
        else if (
          id === "hyperframes" ||
          id === "opencode" ||
          isLocalWebId(id) ||
          id === "worldmonitor" ||
          id === "drawdb"
        )
          listener(id);
      };
      ipcRenderer.on(IpcChannels.LAUNCHER_TAB_STOPPED_CHANNEL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.LAUNCHER_TAB_STOPPED_CHANNEL, handler);
    },
    onLocalWebSelection: (
      listener: (event: { id: LocalWebId; action: string; selection: string }) => void,
    ) => {
      const handler = (_event: Electron.IpcRendererEvent, event: unknown) => {
        if (typeof event !== "object" || event === null) return;
        const { id, action, selection } = event as Record<string, unknown>;
        if (
          isLocalWebId(id) &&
          typeof action === "string" &&
          /^[a-z0-9-]{1,40}$/.test(action) &&
          typeof selection === "string" &&
          selection.length > 0 &&
          selection.length <= 8_000
        )
          listener({ id, action, selection });
      };
      ipcRenderer.on(IpcChannels.LAUNCHER_LOCAL_WEB_SELECTION_CHANNEL, handler);
      return () =>
        ipcRenderer.removeListener(IpcChannels.LAUNCHER_LOCAL_WEB_SELECTION_CHANNEL, handler);
    },
    onT3Update: (
      listener: (
        phase: "running" | "succeeded" | "failed" | "automatic" | "confirmed" | "mac",
      ) => void,
    ) => {
      const handler = (_event: Electron.IpcRendererEvent, phase: unknown) => {
        if (
          phase === "running" ||
          phase === "succeeded" ||
          phase === "failed" ||
          phase === "confirmed" ||
          phase === "automatic" ||
          phase === "mac"
        )
          listener(phase);
      };
      ipcRenderer.on(IpcChannels.LAUNCHER_T3_UPDATE_CHANNEL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.LAUNCHER_T3_UPDATE_CHANNEL, handler);
    },
    onGetStage: (listener: (app: string, stage: string | null, startedAt: number) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, update: unknown) => {
        if (typeof update !== "object" || update === null) return;
        const { app, stage, startedAt } = update as Record<string, unknown>;
        if (
          typeof app === "string" &&
          typeof startedAt === "number" &&
          (stage === null ||
            stage === "approval" ||
            stage === "downloading" ||
            stage === "installing" ||
            stage === "waiting" ||
            stage === "building")
        )
          listener(app, stage, startedAt);
      };
      ipcRenderer.on(IpcChannels.LAUNCHER_GET_STAGE_CHANNEL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.LAUNCHER_GET_STAGE_CHANNEL, handler);
    },
    onT3WindowChange: (listener: (separate: boolean) => void, appId = "t3") => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        separate: unknown,
        id: unknown = "t3",
      ) => {
        if (id === appId && typeof separate === "boolean") listener(separate);
      };
      ipcRenderer.on(IpcChannels.LAUNCHER_T3_WINDOW_CHANNEL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.LAUNCHER_T3_WINDOW_CHANNEL, handler);
    },
    ensure: (
      id: string,
      frequency: "weekly" | "daily" | "open" | "manual" | "now",
      closedVersion?: string,
    ) => invokeLauncher(IpcChannels.LAUNCHER_ENSURE_CHANNEL, { id, frequency, closedVersion }),
    appOpened: (id: string) =>
      invokeLauncher(IpcChannels.LAUNCHER_SOURCE_CHANNEL, { action: "appOpened", id }),
    status: (id: string) => invokeLauncher(IpcChannels.LAUNCHER_STATUS_CHANNEL, id),
    rollback: (id: string, expectedVersion: string, expectedSha256?: string) =>
      invokeLauncher(IpcChannels.LAUNCHER_ROLLBACK_CHANNEL, {
        id,
        expectedVersion,
        ...(expectedSha256 ? { expectedSha256 } : {}),
      }),
    remove: (id: string) => invokeLauncher(IpcChannels.LAUNCHER_REMOVE_CHANNEL, id),
  });
}

// Runs before any app script reads localStorage. See DesktopLegacyLocalStorage.
try {
  const legacyItems: unknown = ipcRenderer.sendSync(IpcChannels.TAKE_LEGACY_LOCAL_STORAGE_CHANNEL);
  if (typeof legacyItems === "object" && legacyItems !== null) {
    if (mergeLegacyLocalStorage(window.localStorage, legacyItems as Record<string, string>)) {
      void ipcRenderer.invoke(IpcChannels.COMPLETE_LEGACY_LOCAL_STORAGE_CHANNEL);
    }
  }
} catch {}

// oxlint-disable-next-line t3code/no-global-process-runtime -- Electron exposes the client platform in its sandboxed preload process.
const clientPlatform = process.platform;

if (clientPlatform === "darwin") {
  // Native buttons ignore Chromium zoom; reserve native points even after reload.
  const syncWindowControlInset = () => {
    document.documentElement.style.setProperty(
      "--desktop-window-controls-inset",
      `${90 / webFrame.getZoomFactor()}px`,
    );
  };
  window.addEventListener("DOMContentLoaded", syncWindowControlInset, { once: true });
  window.addEventListener("resize", syncWindowControlInset);
}

const syncHtmlFullscreen = () => {
  const element = document.fullscreenElement;
  // A preview guest's fullscreen surfaces here as its <webview>, which stays inside the window.
  void ipcRenderer.invoke(
    IpcChannels.SYNC_HTML_FULLSCREEN_CHANNEL,
    element !== null && element.tagName !== "WEBVIEW",
  );
};
// A reload or renderer crash never reports the old document's exit, so each document reports its start.
syncHtmlFullscreen();
document.addEventListener("fullscreenchange", syncHtmlFullscreen);

let primaryPasteEnabled = true;
try {
  primaryPasteEnabled =
    ipcRenderer.sendSync(IpcChannels.GET_PRIMARY_PASTE_ENABLED_CHANNEL) !== false;
} catch {}

if (!primaryPasteEnabled) {
  // Blink pastes the PRIMARY selection on a middle-click mouseup unless it is default-prevented.
  window.addEventListener(
    "mouseup",
    (event) => {
      if (event.button === 1) event.preventDefault();
    },
    true,
  );
}

let appUrlOverrides = new Map<string, string>();
try {
  appUrlOverrides = new Map(
    Object.entries(
      ipcRenderer.sendSync(IpcChannels.GET_APP_URL_OVERRIDES_CHANNEL) as Record<string, string>,
    ),
  );
} catch (error) {
  // oxlint-disable-next-line effecttsgo/global-console -- the preload has no Effect runtime.
  console.warn("Could not read the app address overrides", error);
}

function unwrapEnsureSshEnvironmentResult(result: unknown) {
  if (
    typeof result === "object" &&
    result !== null &&
    "type" in result &&
    result.type === IpcChannels.SSH_PASSWORD_PROMPT_CANCELLED_RESULT
  ) {
    const message =
      "message" in result && typeof result.message === "string"
        ? result.message
        : "SSH authentication cancelled.";
    throw new Error(message);
  }
  return result as Awaited<ReturnType<DesktopBridge["ensureSshEnvironment"]>>;
}

// Toggling this setting relaunches the app; cache per window to avoid repeated sync IPC.
let cachedLocalEnvironmentEnabled: boolean | undefined;

contextBridge.exposeInMainWorld("desktopBridge", {
  captureAppView: (request) => ipcRenderer.invoke(IpcChannels.CAPTURE_APP_VIEW_CHANNEL, request),
  smokeAppUrlOverrides: ipcRenderer.sendSync(
    IpcChannels.GET_SMOKE_APP_URL_OVERRIDES_CHANNEL,
  ) as Record<string, string>,
  hostedWorkspaces: {
    probe: (origin) => ipcRenderer.invoke(IpcChannels.HOSTED_WORKSPACES_PROBE_CHANNEL, origin),
    sync: (workspaces) =>
      ipcRenderer.invoke(IpcChannels.HOSTED_WORKSPACES_SYNC_CHANNEL, workspaces),
  },
  scopedBrowserControl: {
    getState: () => ipcRenderer.invoke(IpcChannels.SCOPED_BROWSER_CONTROL_GET_CHANNEL),
    setEnabled: (enabled) =>
      ipcRenderer.invoke(IpcChannels.SCOPED_BROWSER_CONTROL_SET_CHANNEL, enabled),
  },
  browserControl: {
    getState: () => ipcRenderer.invoke(IpcChannels.BROWSER_CONTROL_GET_CHANNEL),
    setEnabled: (enabled) => ipcRenderer.invoke(IpcChannels.BROWSER_CONTROL_SET_CHANNEL, enabled),
  },
  workspaces: createWorkspaceBridge({
    invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    onChanged: (listener) => {
      const handler = () => listener();
      ipcRenderer.on(IpcChannels.WORKSPACE_CHANGED_CHANNEL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.WORKSPACE_CHANGED_CHANNEL, handler);
    },
  }),
  approvals: {
    list: () => ipcRenderer.invoke(IpcChannels.NATIVE_APPROVALS_LIST_CHANNEL),
    decide: (id, approve) =>
      ipcRenderer.invoke(IpcChannels.NATIVE_APPROVALS_DECIDE_CHANNEL, { id, approve }),
  },
  appShortcuts: {
    getState: () => ipcRenderer.invoke(IpcChannels.APP_SHORTCUTS_STATE_CHANNEL),
    setBinding: (binding) => ipcRenderer.invoke(IpcChannels.APP_SHORTCUTS_SET_CHANNEL, binding),
    reportSelection: (selection) =>
      ipcRenderer.invoke(IpcChannels.APP_SHORTCUTS_SELECTION_CHANNEL, selection),
    acknowledgeOpen: (ack) => ipcRenderer.invoke(IpcChannels.APP_SHORTCUTS_ACK_CHANNEL, ack),
    setRecording: (active) =>
      ipcRenderer.invoke(IpcChannels.APP_SHORTCUTS_RECORDING_CHANNEL, active),
    onOpen: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        request: { requestId: string; appKey: string | null },
      ) => listener(request);
      ipcRenderer.on(IpcChannels.APP_SHORTCUTS_OPEN_CHANNEL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.APP_SHORTCUTS_OPEN_CHANNEL, handler);
    },
    onChanged: (listener) => {
      const handler = () => listener();
      ipcRenderer.on(IpcChannels.APP_SHORTCUTS_CHANGED_CHANNEL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.APP_SHORTCUTS_CHANGED_CHANNEL, handler);
    },
  },
  native: {
    closeWorkspaceApps: () => ipcRenderer.invoke(IpcChannels.WORKSPACE_APPS_CLOSE_CHANNEL),
    closeWorkspaceApp: (guestId) =>
      ipcRenderer.invoke(IpcChannels.WORKSPACE_APP_CLOSE_CHANNEL, guestId),
    awaitWorkspaceAppFirstPaint: (guestId) =>
      ipcRenderer.invoke(IpcChannels.WORKSPACE_APP_FIRST_PAINT_CHANNEL, guestId),
    onWorkspaceAppClosed: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, guestId: number) => listener(guestId);
      ipcRenderer.on(IpcChannels.WORKSPACE_APP_CLOSED_CHANNEL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.WORKSPACE_APP_CLOSED_CHANNEL, handler);
    },
    onAppMemoryPressure: (listener) => {
      const handler = () => listener();
      ipcRenderer.on(IpcChannels.WORKSPACE_APP_MEMORY_PRESSURE_CHANNEL, handler);
      return () =>
        ipcRenderer.removeListener(IpcChannels.WORKSPACE_APP_MEMORY_PRESSURE_CHANNEL, handler);
    },
    menuBarPreferences: () => ipcRenderer.invoke(IpcChannels.NATIVE_MENU_BAR_GET_CHANNEL),
    updateMenuBarPreferences: (preferences) =>
      ipcRenderer.invoke(IpcChannels.NATIVE_MENU_BAR_SET_CHANNEL, preferences),
    voiceSetup: (command, operationId) =>
      ipcRenderer.invoke(IpcChannels.NATIVE_VOICE_SETUP_CHANNEL, { command, operationId }),
    abortVoiceSetup: (abortOperationId) =>
      ipcRenderer.invoke(IpcChannels.NATIVE_VOICE_SETUP_CHANNEL, { abortOperationId }),
    onVoiceSetupEvent: (listener) => {
      // The sandboxed preload can require only "electron"; the window decodes the event (NativeSettings).
      const handler = (_event: Electron.IpcRendererEvent, value: unknown) =>
        listener(value as Parameters<typeof listener>[0]);
      ipcRenderer.on(IpcChannels.NATIVE_VOICE_SETUP_EVENT_CHANNEL, handler);
      return () =>
        ipcRenderer.removeListener(IpcChannels.NATIVE_VOICE_SETUP_EVENT_CHANNEL, handler);
    },
    voicePreferences: () => ipcRenderer.invoke(IpcChannels.NATIVE_VOICE_PREFERENCES_CHANNEL),
    setVoiceEnabled: (enabled) =>
      ipcRenderer.invoke(IpcChannels.NATIVE_VOICE_ENABLED_CHANNEL, enabled),
    setLaunchAtLogin: (enabled) =>
      ipcRenderer.invoke(IpcChannels.NATIVE_VOICE_LAUNCH_AT_LOGIN_CHANNEL, enabled),
    getLoginItem: () => ipcRenderer.invoke(IpcChannels.NATIVE_LOGIN_ITEM_CHANNEL, null),
    setLoginItem: (enabled) => ipcRenderer.invoke(IpcChannels.NATIVE_LOGIN_ITEM_CHANNEL, enabled),
    voiceMicrophones: () => ipcRenderer.invoke(IpcChannels.NATIVE_VOICE_MICROPHONES_CHANNEL),
    updateVoicePreferences: (preferences) =>
      ipcRenderer.invoke(IpcChannels.NATIVE_VOICE_UPDATE_CHANNEL, preferences),
    companionWarnings: () => ipcRenderer.invoke(IpcChannels.NATIVE_COMPANION_WARNINGS_CHANNEL),
    reportFloatingHover: (inside: boolean) =>
      ipcRenderer.send(IpcChannels.FLOATING_POINTER_HOVER_CHANNEL, inside),
    listPermissions: () => ipcRenderer.invoke(IpcChannels.NATIVE_LIST_PERMISSIONS_CHANNEL),
    openPermissionHelp: (permission) =>
      ipcRenderer.invoke(IpcChannels.NATIVE_PERMISSION_HELP_CHANNEL, permission),
    openClips: () => ipcRenderer.invoke(IpcChannels.NATIVE_OPEN_CLIPS_CHANNEL),
    newMeetingNote: (title: string) =>
      ipcRenderer.invoke(IpcChannels.NATIVE_NEW_MEETING_NOTE_CHANNEL, { title }),
    onOpenApp: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, appId: unknown) => {
        if (
          appId === "calendar" ||
          appId === "voice" ||
          appId === "meeting-notes" ||
          appId === "clips" ||
          appId === "chat" ||
          appId === "native-settings" ||
          appId === "voice-settings"
        )
          listener(appId);
      };
      ipcRenderer.on(IpcChannels.NATIVE_OPEN_APP_CHANNEL, handler);
      return () => ipcRenderer.removeListener(IpcChannels.NATIVE_OPEN_APP_CHANNEL, handler);
    },
  },
  connectConfig:
    typeof __T3CODE_BUILD_CONNECT_CONFIG__ === "undefined" ? null : __T3CODE_BUILD_CONNECT_CONFIG__,
  isCustomFrontend: () => ipcRenderer.sendSync(IpcChannels.IS_CUSTOM_FRONTEND_CHANNEL) === true,
  restoreBundledFrontend: () => ipcRenderer.invoke(IpcChannels.RESTORE_BUNDLED_FRONTEND_CHANNEL),
  chooseCustomFrontend: () => ipcRenderer.invoke(IpcChannels.CHOOSE_CUSTOM_FRONTEND_CHANNEL),
  getDatabaseMigrationProgress: () =>
    ipcRenderer.invoke(IpcChannels.GET_DATABASE_MIGRATION_PROGRESS_CHANNEL),
  getAppBranding: () => {
    const result = ipcRenderer.sendSync(IpcChannels.GET_APP_BRANDING_CHANNEL);
    if (typeof result !== "object" || result === null) {
      return null;
    }
    return result as ReturnType<DesktopBridge["getAppBranding"]>;
  },
  getRelayTelemetryEnabled: () => {
    const enabled = ipcRenderer.sendSync(IpcChannels.GET_RELAY_TELEMETRY_ENABLED_CHANNEL);
    return enabled === null ? null : enabled === true;
  },
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  getClientPlatform: () => clientPlatform,
  restartAudioService: () => ipcRenderer.invoke(IpcChannels.RESTART_AUDIO_SERVICE_CHANNEL),
  exportDiagnostics: () => ipcRenderer.invoke(IpcChannels.EXPORT_DIAGNOSTICS_CHANNEL),
  onProcessExits: (listener) => {
    const drain = () =>
      void ipcRenderer
        .invoke(IpcChannels.DRAIN_PROCESS_EXITS_CHANNEL)
        .then((exits) => (Array.isArray(exits) && exits.length > 0 ? listener(exits) : undefined))
        .catch(() => undefined);
    ipcRenderer.on(IpcChannels.PROCESS_EXITS_RECORDED_CHANNEL, drain);
    drain();
    return () => ipcRenderer.removeListener(IpcChannels.PROCESS_EXITS_RECORDED_CHANNEL, drain);
  },
  setNotificationBadge: (badge) =>
    ipcRenderer.invoke(IpcChannels.SET_NOTIFICATION_BADGE_CHANNEL, badge),
  onNotificationBadgeClear: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IpcChannels.SET_NOTIFICATION_BADGE_CHANNEL, handler);
    return () => ipcRenderer.removeListener(IpcChannels.SET_NOTIFICATION_BADGE_CHANNEL, handler);
  },
  threadNotifications: {
    show: (notification) =>
      ipcRenderer.invoke(IpcChannels.SHOW_THREAD_NOTIFICATION_CHANNEL, notification),
    close: (id) => ipcRenderer.invoke(IpcChannels.CLOSE_THREAD_NOTIFICATION_CHANNEL, id),
    setReady: (ready) => ipcRenderer.invoke(IpcChannels.THREAD_NOTIFICATION_READY_CHANNEL, ready),
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, event: Parameters<typeof listener>[0]) =>
        listener(event);
      ipcRenderer.on(IpcChannels.THREAD_NOTIFICATION_EVENT_CHANNEL, handler);
      return () =>
        ipcRenderer.removeListener(IpcChannels.THREAD_NOTIFICATION_EVENT_CHANNEL, handler);
    },
  },
  onSystemResume: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IpcChannels.SYSTEM_RESUME_CHANNEL, handler);
    return () => ipcRenderer.removeListener(IpcChannels.SYSTEM_RESUME_CHANNEL, handler);
  },
  onTrackpadScrollBegin: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IpcChannels.TRACKPAD_SCROLL_BEGIN_CHANNEL, handler);
    return () => ipcRenderer.removeListener(IpcChannels.TRACKPAD_SCROLL_BEGIN_CHANNEL, handler);
  },
  onTrackpadScrollEnd: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IpcChannels.TRACKPAD_SCROLL_END_CHANNEL, handler);
    return () => ipcRenderer.removeListener(IpcChannels.TRACKPAD_SCROLL_END_CHANNEL, handler);
  },
  flushLocalStorage: () => ipcRenderer.invoke(IpcChannels.FLUSH_LOCAL_STORAGE_CHANNEL),
  revealWindow: () => ipcRenderer.invoke(IpcChannels.REVEAL_WINDOW_CHANNEL),
  allowThreadPopout: (name) => ipcRenderer.invoke(IpcChannels.ALLOW_THREAD_POPOUT_CHANNEL, name),
  revealThreadPopout: (name) => ipcRenderer.invoke(IpcChannels.REVEAL_THREAD_POPOUT_CHANNEL, name),
  getPrimaryPasteEnabled: () => primaryPasteEnabled,
  getAppUrlOverride: (app) => appUrlOverrides.get(app) ?? null,
  getSystemLocale: () => {
    const result = ipcRenderer.sendSync(IpcChannels.GET_SYSTEM_LOCALE_CHANNEL);
    return typeof result === "string" ? result : null;
  },
  getPreferredSystemLanguages: () => {
    const result: unknown = ipcRenderer.sendSync(
      IpcChannels.GET_PREFERRED_SYSTEM_LANGUAGES_CHANNEL,
    );
    return Array.isArray(result) ? result.filter((tag) => typeof tag === "string") : [];
  },
  getLocalEnvironmentBootstraps: () => {
    const result = ipcRenderer.sendSync(IpcChannels.GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL);
    if (!Array.isArray(result)) {
      return [];
    }
    return result as ReturnType<DesktopBridge["getLocalEnvironmentBootstraps"]>;
  },
  getLocalEnvironmentBearerToken: (rejectedToken) =>
    ipcRenderer.invoke(IpcChannels.GET_LOCAL_ENVIRONMENT_BEARER_TOKEN_CHANNEL, rejectedToken),
  getLocalEnvironmentEnabled: () => {
    cachedLocalEnvironmentEnabled ??=
      ipcRenderer.sendSync(IpcChannels.GET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL) !== false;
    return cachedLocalEnvironmentEnabled;
  },
  setLocalEnvironmentEnabled: (enabled) => {
    cachedLocalEnvironmentEnabled = undefined;
    return ipcRenderer.invoke(IpcChannels.SET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL, enabled);
  },
  getHostEnvironmentId: () => ipcRenderer.invoke(IpcChannels.GET_HOST_ENVIRONMENT_ID_CHANNEL),
  getClientSettings: () => ipcRenderer.invoke(IpcChannels.GET_CLIENT_SETTINGS_CHANNEL),
  setClientSettings: (settings) =>
    ipcRenderer.invoke(IpcChannels.SET_CLIENT_SETTINGS_CHANNEL, settings),
  requestSnapShotPermissions: (includeAccessibility) =>
    ipcRenderer.invoke(IpcChannels.REQUEST_SNAP_SHOT_PERMISSIONS_CHANNEL, includeAccessibility),
  getSnapShotState: () => ipcRenderer.invoke(IpcChannels.GET_SNAP_SHOT_STATE_CHANNEL),
  getComputerUsePermissions: () =>
    ipcRenderer.invoke(IpcChannels.GET_COMPUTER_USE_PERMISSIONS_CHANNEL),
  requestComputerUsePermission: (kind) =>
    ipcRenderer.invoke(IpcChannels.REQUEST_COMPUTER_USE_PERMISSION_CHANNEL, kind),
  setupSnapShot: (action) => ipcRenderer.invoke(IpcChannels.SETUP_SNAP_SHOT_CHANNEL, action),
  previewSnapShotConfig: (request) =>
    ipcRenderer.invoke(IpcChannels.PREVIEW_SNAP_SHOT_CONFIG_CHANNEL, request),
  applySnapShotConfig: (id) => ipcRenderer.invoke(IpcChannels.APPLY_SNAP_SHOT_CONFIG_CHANNEL, id),
  checkSnapShotShortcut: (shortcut) =>
    ipcRenderer.invoke(IpcChannels.CHECK_SNAP_SHOT_SHORTCUT_CHANNEL, shortcut),
  setSnapShotShortcutSuppressed: (suppressed) =>
    ipcRenderer.invoke(IpcChannels.SET_SNAP_SHOT_SHORTCUT_SUPPRESSED_CHANNEL, suppressed),
  listPendingSnapShots: () => ipcRenderer.invoke(IpcChannels.LIST_PENDING_SNAP_SHOTS_CHANNEL),
  readSnapShot: (id) => ipcRenderer.invoke(IpcChannels.READ_SNAP_SHOT_CHANNEL, id),
  setSnapShotAnimationDestination: (destination) =>
    ipcRenderer.invoke(IpcChannels.SET_SNAP_SHOT_ANIMATION_DESTINATION_CHANNEL, destination),
  dismissSnapShotAnimation: (id) =>
    ipcRenderer.invoke(IpcChannels.DISMISS_SNAP_SHOT_ANIMATION_CHANNEL, id),
  acknowledgeSnapShot: (id) => ipcRenderer.invoke(IpcChannels.ACKNOWLEDGE_SNAP_SHOT_CHANNEL, id),
  getConnectionCatalog: () => ipcRenderer.invoke(IpcChannels.GET_CONNECTION_CATALOG_CHANNEL),
  setConnectionCatalog: (catalog, sshTunnelClaim) =>
    ipcRenderer.invoke(
      IpcChannels.SET_CONNECTION_CATALOG_CHANNEL,
      sshTunnelClaim === undefined ? catalog : { catalog, sshTunnelClaim },
    ),
  discoverSshHosts: () => ipcRenderer.invoke(IpcChannels.DISCOVER_SSH_HOSTS_CHANNEL),
  resolveSshHost: (alias) => ipcRenderer.invoke(IpcChannels.RESOLVE_SSH_HOST_CHANNEL, alias),
  ensureSshEnvironment: async (target, options) =>
    unwrapEnsureSshEnvironmentResult(
      await ipcRenderer.invoke(IpcChannels.ENSURE_SSH_ENVIRONMENT_CHANNEL, {
        target,
        ...(options === undefined ? {} : { options }),
      }),
    ),
  releaseSshTunnelClaim: (claim) =>
    ipcRenderer.invoke(IpcChannels.RELEASE_SSH_TUNNEL_CLAIM_CHANNEL, claim),
  disconnectSshEnvironment: (target) =>
    ipcRenderer.invoke(IpcChannels.DISCONNECT_SSH_ENVIRONMENT_CHANNEL, target),
  fetchSshEnvironmentDescriptor: (httpBaseUrl) =>
    ipcRenderer.invoke(IpcChannels.FETCH_SSH_ENVIRONMENT_DESCRIPTOR_CHANNEL, { httpBaseUrl }),
  bootstrapSshBearerSession: (httpBaseUrl, credential) =>
    ipcRenderer.invoke(IpcChannels.BOOTSTRAP_SSH_BEARER_SESSION_CHANNEL, {
      httpBaseUrl,
      credential,
    }),
  fetchSshSessionState: (httpBaseUrl, bearerToken) =>
    ipcRenderer.invoke(IpcChannels.FETCH_SSH_SESSION_STATE_CHANNEL, { httpBaseUrl, bearerToken }),
  onSshPasswordPrompt: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, request: unknown) => {
      if (typeof request !== "object" || request === null) return;
      listener(request as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(IpcChannels.SSH_PASSWORD_PROMPT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.SSH_PASSWORD_PROMPT_CHANNEL, wrappedListener);
    };
  },
  onSshPasswordPromptSettled: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, requestId: unknown) => {
      if (typeof requestId !== "string") return;
      listener(requestId);
    };

    ipcRenderer.on(IpcChannels.SSH_PASSWORD_PROMPT_SETTLED_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.SSH_PASSWORD_PROMPT_SETTLED_CHANNEL, wrappedListener);
    };
  },
  resolveSshPasswordPrompt: (requestId, password) =>
    ipcRenderer.invoke(IpcChannels.RESOLVE_SSH_PASSWORD_PROMPT_CHANNEL, { requestId, password }),
  getServerExposureState: () => ipcRenderer.invoke(IpcChannels.GET_SERVER_EXPOSURE_STATE_CHANNEL),
  setServerExposureMode: (mode) =>
    ipcRenderer.invoke(IpcChannels.SET_SERVER_EXPOSURE_MODE_CHANNEL, mode),
  setTailscaleServeEnabled: (input) =>
    ipcRenderer.invoke(IpcChannels.SET_TAILSCALE_SERVE_ENABLED_CHANNEL, input),
  getAdvertisedEndpoints: () => ipcRenderer.invoke(IpcChannels.GET_ADVERTISED_ENDPOINTS_CHANNEL),
  getWslState: () => ipcRenderer.invoke(IpcChannels.GET_WSL_STATE_CHANNEL),
  setWslBackendEnabled: (enabled) =>
    ipcRenderer.invoke(IpcChannels.SET_WSL_BACKEND_ENABLED_CHANNEL, enabled),
  setWslDistro: (distro) => ipcRenderer.invoke(IpcChannels.SET_WSL_DISTRO_CHANNEL, distro),
  setWslOnly: (enabled) => ipcRenderer.invoke(IpcChannels.SET_WSL_ONLY_CHANNEL, enabled),
  pickFolder: (options) => ipcRenderer.invoke(IpcChannels.PICK_FOLDER_CHANNEL, options),
  toLocalBackendPath: (backendId, path) =>
    ipcRenderer.invoke(IpcChannels.TO_LOCAL_BACKEND_PATH_CHANNEL, { backendId, path }),
  pickProjectFavicon: (initialPath) =>
    ipcRenderer.invoke(IpcChannels.PICK_PROJECT_FAVICON_CHANNEL, initialPath),
  pickThemeFiles: () => ipcRenderer.invoke(IpcChannels.PICK_THEME_FILES_CHANNEL, undefined),
  setTheme: (theme) => ipcRenderer.invoke(IpcChannels.SET_THEME_CHANNEL, theme),
  receiveProviderAuthCallback: (url: string) =>
    ipcRenderer.invoke(IpcChannels.RECEIVE_PROVIDER_AUTH_CALLBACK_CHANNEL, url),
  cancelProviderAuthCallback: (url: string) =>
    ipcRenderer.invoke(IpcChannels.CANCEL_PROVIDER_AUTH_CALLBACK_CHANNEL, url),
  startFileDrag: (input) => ipcRenderer.invoke(IpcChannels.START_FILE_DRAG_CHANNEL, input),
  stagePrintPreview: (pdf) => ipcRenderer.invoke(IpcChannels.STAGE_PRINT_PREVIEW_CHANNEL, pdf),
  finishPrintPreview: (id, open) =>
    ipcRenderer.invoke(IpcChannels.FINISH_PRINT_PREVIEW_CHANNEL, { id, open }),
  openExternal: (url: string) => ipcRenderer.invoke(IpcChannels.OPEN_EXTERNAL_CHANNEL, url),
  readMedia: (url: string) => ipcRenderer.invoke(IpcChannels.READ_MEDIA_CHANNEL, url),
  ...(clientPlatform === "linux" && (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP)
    ? { takeWslImagePaste: () => ipcRenderer.invoke(IpcChannels.TAKE_WSL_IMAGE_PASTE_CHANNEL) }
    : {}),
  writeClipboardPng: (png: Uint8Array) =>
    ipcRenderer.invoke(IpcChannels.WRITE_CLIPBOARD_PNG_CHANNEL, png),
  copyFile: (input) => ipcRenderer.invoke(IpcChannels.COPY_FILE_CHANNEL, input),
  checkSystemPermission: (pane: string) =>
    ipcRenderer.invoke(IpcChannels.CHECK_SYSTEM_PERMISSION_CHANNEL, pane),
  appleSpeech: {
    supportedLocales: () =>
      ipcRenderer.invoke(IpcChannels.APPLE_SPEECH_AVAILABLE_CHANNEL, undefined),
    prepare: (locale: string) =>
      ipcRenderer.invoke(IpcChannels.APPLE_SPEECH_PREPARE_CHANNEL, locale),
    transcribe: (input: { locale: string; pcm: Uint8Array }) =>
      ipcRenderer.invoke(IpcChannels.APPLE_SPEECH_TRANSCRIBE_CHANNEL, input),
  },
  openSystemSettings: (pane: string) =>
    ipcRenderer.invoke(IpcChannels.OPEN_SYSTEM_SETTINGS_CHANNEL, pane),
  probeRemoteEditors: () => ipcRenderer.invoke(IpcChannels.PROBE_REMOTE_EDITORS_CHANNEL, undefined),
  pasteAsText: (threadPopoutName) =>
    ipcRenderer.invoke(IpcChannels.PASTE_AS_TEXT_CHANNEL, threadPopoutName),
  onMenuAction: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (typeof action !== "string") return;
      listener(action);
    };

    ipcRenderer.on(IpcChannels.MENU_ACTION_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.MENU_ACTION_CHANNEL, wrappedListener);
    };
  },
  onSnapShotEvent: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, event: unknown) => {
      if (!isSnapShotEvent(event)) return;
      listener(event);
    };

    ipcRenderer.on(IpcChannels.SNAP_SHOT_EVENT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.SNAP_SHOT_EVENT_CHANNEL, wrappedListener);
    };
  },
  onQuitShortcut: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, hint: unknown) => {
      if (typeof hint !== "object" || hint === null || !("state" in hint)) return;
      if (hint.state === "up") {
        listener({ state: "up" });
        return;
      }
      if (hint.state === "saving") {
        listener({ state: "saving" });
        return;
      }
      if (
        hint.state === "down" &&
        "mode" in hint &&
        (hint.mode === "hold" || hint.mode === "double-click")
      ) {
        listener({ state: "down", mode: hint.mode });
      }
    };

    ipcRenderer.on(IpcChannels.QUIT_SHORTCUT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.QUIT_SHORTCUT_CHANNEL, wrappedListener);
    };
  },
  getWindowFullscreenState: () =>
    ipcRenderer.sendSync(IpcChannels.GET_WINDOW_FULLSCREEN_STATE_CHANNEL) === true,
  getWindowZoomFactor: () => webFrame.getZoomFactor(),
  onWindowFullscreenStateChange: (listener, threadPopoutName) => {
    const wrappedListener = (
      _event: Electron.IpcRendererEvent,
      fullscreen: unknown,
      frameName: unknown,
    ) => {
      if (typeof fullscreen !== "boolean" || frameName !== threadPopoutName) return;
      listener(fullscreen);
    };

    ipcRenderer.on(IpcChannels.WINDOW_FULLSCREEN_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.WINDOW_FULLSCREEN_STATE_CHANNEL, wrappedListener);
    };
  },
  onWindowHiddenStateChange: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, hidden: unknown) => {
      if (typeof hidden === "boolean") listener(hidden);
    };

    ipcRenderer.on(IpcChannels.WINDOW_HIDDEN_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.WINDOW_HIDDEN_STATE_CHANNEL, wrappedListener);
    };
  },
  getUpdateState: () => ipcRenderer.invoke(IpcChannels.UPDATE_GET_STATE_CHANNEL),
  setUpdateChannel: (channel, minimumVersion) =>
    ipcRenderer.invoke(IpcChannels.UPDATE_SET_CHANNEL_CHANNEL, { channel, minimumVersion }),
  checkForUpdate: () => ipcRenderer.invoke(IpcChannels.UPDATE_CHECK_CHANNEL),
  downloadUpdate: () => ipcRenderer.invoke(IpcChannels.UPDATE_DOWNLOAD_CHANNEL),
  installUpdate: (expectedVersion) =>
    ipcRenderer.invoke(IpcChannels.UPDATE_INSTALL_CHANNEL, expectedVersion),
  cliCommand: {
    getState: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_GET_STATE_CHANNEL),
    install: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_INSTALL_CHANNEL),
    uninstall: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_UNINSTALL_CHANNEL),
    addToPath: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_ADD_TO_PATH_CHANNEL),
  },
  onUpdateState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(IpcChannels.UPDATE_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.UPDATE_STATE_CHANNEL, wrappedListener);
    };
  },
  webLinks: {
    setReady: (ready) => ipcRenderer.invoke(IpcChannels.WEB_LINK_READY_CHANNEL, ready),
    onOpen: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, url: unknown) => {
        if (typeof url === "string") listener(url);
      };
      ipcRenderer.on(IpcChannels.WEB_LINK_OPEN_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(IpcChannels.WEB_LINK_OPEN_CHANNEL, wrappedListener);
      };
    },
  },
  appActivation: {
    setReady: (ready) =>
      ipcRenderer.invoke(IpcChannels.DESKTOP_APP_ACTIVATION_READY_CHANNEL, ready),
    complete: (response) =>
      ipcRenderer.invoke(IpcChannels.DESKTOP_APP_ACTIVATION_COMPLETE_CHANNEL, response),
    onRequest: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, request: unknown) => {
        if (typeof request !== "object" || request === null) return;
        listener(request as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(IpcChannels.DESKTOP_APP_ACTIVATION_REQUEST_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(
          IpcChannels.DESKTOP_APP_ACTIVATION_REQUEST_CHANNEL,
          wrappedListener,
        );
      };
    },
  },
  preview: {
    setForwardedShortcuts: (shortcuts) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_FORWARDED_SHORTCUTS_CHANNEL, shortcuts),
    createTab: (tabId, defaults) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CREATE_TAB_CHANNEL, {
        tabId,
        zoomFactor: defaults?.zoomFactor,
        serverTab: defaults?.serverTab,
        colorScheme: defaults?.colorScheme,
      }),
    closeTab: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_CLOSE_TAB_CHANNEL, { tabId }),
    registerWebview: (tabId, webContentsId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_REGISTER_WEBVIEW_CHANNEL, { tabId, webContentsId }),
    navigate: (tabId, url) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_NAVIGATE_CHANNEL, { tabId, url }),
    goBack: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_GO_BACK_CHANNEL, { tabId }),
    goForward: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_GO_FORWARD_CHANNEL, { tabId }),
    refresh: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_REFRESH_CHANNEL, { tabId }),
    stopLoading: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_STOP_LOADING_CHANNEL, { tabId }),
    zoomIn: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_ZOOM_IN_CHANNEL, { tabId }),
    zoomOut: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_ZOOM_OUT_CHANNEL, { tabId }),
    resetZoom: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_RESET_ZOOM_CHANNEL, { tabId }),
    setZoomFactor: (tabId, zoomFactor) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_ZOOM_FACTOR_CHANNEL, { tabId, zoomFactor }),
    hardReload: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_HARD_RELOAD_CHANNEL, { tabId }),
    setColorScheme: (tabId, colorScheme) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_COLOR_SCHEME_CHANNEL, { tabId, colorScheme }),
    setAudioMuted: (tabId, audioMuted) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_AUDIO_MUTED_CHANNEL, { tabId, audioMuted }),
    findInPage: (tabId, text, { forward, newSession }) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_FIND_IN_PAGE_CHANNEL, {
        tabId,
        text,
        forward,
        newSession,
      }),
    stopFindInPage: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_STOP_FIND_IN_PAGE_CHANNEL, { tabId }),
    setShown: (tabId, shown) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_SHOWN_CHANNEL, { tabId, shown }),
    setCaptureDrawn: (tabId, drawn) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_CAPTURE_DRAWN_CHANNEL, { tabId, drawn }),
    openDevTools: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_OPEN_DEVTOOLS_CHANNEL, { tabId }),
    closeDevTools: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CLOSE_DEVTOOLS_CHANNEL, { tabId }),
    listBrowserImportSources: () => ipcRenderer.invoke(IpcChannels.PREVIEW_IMPORT_SOURCES_CHANNEL),
    importBrowserCookies: (input) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_IMPORT_COOKIES_CHANNEL, input),
    clearCookies: (environmentId, profileId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CLEAR_COOKIES_CHANNEL, { environmentId, profileId }),
    clearCache: (environmentId, profileId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CLEAR_CACHE_CHANNEL, { environmentId, profileId }),
    getPreviewConfig: (environmentId, profileId, tunnelLoopback) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_GET_CONFIG_CHANNEL, {
        environmentId,
        profileId,
        tunnelLoopback,
      }),
    signOutAgentNativeAccount: (environmentId, profileId, url) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_LOGOUT_ACCOUNT_CHANNEL, {
        environmentId,
        profileId,
        url,
      }),
    readAgentNativeAccount: (environmentId, profileId, url) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_READ_ACCOUNT_CHANNEL, {
        environmentId,
        profileId,
        url,
      }),
    requestStarterSetup: (environmentId, request) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_STARTER_SETUP_CHANNEL, {
        environmentId,
        request,
      }),
    onTunnelAccessRequest: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, request: unknown) => {
        if (typeof request !== "object" || request === null) return;
        listener(request as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(
          IpcChannels.PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL,
          wrappedListener,
        );
    },
    resolveTunnelAccess: (requestId, url) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_TUNNEL_ACCESS_RESOLVE_CHANNEL, { requestId, url }),
    forwardPort: (environmentId, remotePort) =>
      ipcRenderer.invoke(IpcChannels.PORT_FORWARD_START_CHANNEL, { environmentId, remotePort }),
    stopPortForward: (environmentId, remotePort) =>
      ipcRenderer.invoke(IpcChannels.PORT_FORWARD_STOP_CHANNEL, { environmentId, remotePort }),
    listPortForwards: () => ipcRenderer.invoke(IpcChannels.PORT_FORWARD_LIST_CHANNEL),
    sharesLoopback: (environmentId) =>
      ipcRenderer.invoke(IpcChannels.PORT_FORWARD_SHARES_LOOPBACK_CHANNEL, { environmentId }),
    onPortForwards: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, forwards: unknown) => {
        if (!Array.isArray(forwards)) return;
        listener(forwards);
      };
      ipcRenderer.on(IpcChannels.PORT_FORWARD_CHANGE_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PORT_FORWARD_CHANGE_CHANNEL, wrappedListener);
    },
    setAnnotationTheme: (theme) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_ANNOTATION_THEME_CHANNEL, { theme }),
    setAnnotationSendEnabled: (tabId, enabled) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_ANNOTATION_SEND_ENABLED_CHANNEL, {
        tabId,
        enabled,
      }),
    annotationVoice: {
      onEvent: (listener) => {
        const onEvent = (_event: Electron.IpcRendererEvent, tabId: string, value: unknown) => {
          if (typeof tabId !== "string" || typeof value !== "object" || value === null) return;
          listener(tabId, value as DesktopPreviewAnnotationVoiceEvent);
        };
        ipcRenderer.on(IpcChannels.PREVIEW_ANNOTATION_VOICE_EVENT_CHANNEL, onEvent);
        return () => ipcRenderer.off(IpcChannels.PREVIEW_ANNOTATION_VOICE_EVENT_CHANNEL, onEvent);
      },
      update: (state) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_ANNOTATION_VOICE_STATE_CHANNEL, state),
    },
    pickElement: (tabId, voice) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_PICK_ELEMENT_CHANNEL, { tabId, voice }),
    cancelPickElement: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CANCEL_PICK_ELEMENT_CHANNEL, { tabId }),
    captureScreenshot: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CAPTURE_SCREENSHOT_CHANNEL, { tabId }),
    revealArtifact: (path) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_REVEAL_ARTIFACT_CHANNEL, { path }),
    copyArtifactToClipboard: (path) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_COPY_ARTIFACT_CHANNEL, { path }),
    readArtifact: (artifactId, maxBytes) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_READ_ARTIFACT_CHANNEL, { artifactId, maxBytes }),
    pictureInPicture: {
      open: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_PICTURE_IN_PICTURE_OPEN_CHANNEL, { tabId }),
      close: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_PICTURE_IN_PICTURE_CLOSE_CHANNEL, { tabId }),
    },
    recording: {
      onInput: (listener) => {
        const wrappedListener = (_event: Electron.IpcRendererEvent, event: unknown) => {
          if (typeof event !== "object" || event === null) return;
          listener(event as DesktopPreviewRecordingInputEvent);
        };
        ipcRenderer.on(IpcChannels.PREVIEW_RECORDING_INPUT_CHANNEL, wrappedListener);
        return () =>
          ipcRenderer.removeListener(IpcChannels.PREVIEW_RECORDING_INPUT_CHANNEL, wrappedListener);
      },
      startScreencast: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_RECORDING_START_CHANNEL, { tabId }),
      stopScreencast: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_RECORDING_STOP_CHANNEL, { tabId }),
      save: (tabId, mimeType, data) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_RECORDING_SAVE_CHANNEL, {
          tabId,
          mimeType,
          data,
        }),
    },
    onStateChange: (listener) => {
      const wrappedListener = (
        _event: Electron.IpcRendererEvent,
        tabId: unknown,
        state: unknown,
      ) => {
        if (typeof tabId !== "string" || typeof state !== "object" || state === null) return;
        listener(tabId, state as DesktopPreviewTabState);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_STATE_CHANGE_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_STATE_CHANGE_CHANNEL, wrappedListener);
    },
    onPointerEvent: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, pointerEvent: unknown) => {
        if (typeof pointerEvent !== "object" || pointerEvent === null) return;
        listener(pointerEvent as DesktopPreviewPointerEvent);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_POINTER_EVENT_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_POINTER_EVENT_CHANNEL, wrappedListener);
    },
    onOpenLink: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, linkEvent: unknown) => {
        if (typeof linkEvent !== "object" || linkEvent === null) return;
        listener(linkEvent as DesktopPreviewOpenLinkEvent);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_OPEN_LINK_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_OPEN_LINK_CHANNEL, wrappedListener);
    },
    onFindResult: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, findEvent: unknown) => {
        if (typeof findEvent !== "object" || findEvent === null) return;
        listener(findEvent as DesktopPreviewFindResultEvent);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_FIND_RESULT_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_FIND_RESULT_CHANNEL, wrappedListener);
    },
  },
} satisfies DesktopBridge);
