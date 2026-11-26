import { readMeetingAppIcon } from "./app-icon.ts";
import {
  bootMeetingAuxiliary,
  type MeetingAuxiliaryOptions,
  type MeetingAuxiliary,
} from "./auxiliary.ts";
import { createMeetingDesktop, type DesktopMeetingOptions } from "./desktop.ts";
import { waitForQuitWork } from "./flow.ts";
import {
  bootMeetingSurfaces,
  type MenuEntry,
  type SurfaceWindow,
  type SurfaceWindowOptions,
  type MeetingSurfacesOptions,
} from "./surfaces.ts";

type Rectangle = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
type PowerEvent = "suspend" | "resume" | "lock-screen" | "unlock-screen";
export type MeetingElectronHost = {
  BrowserWindow: new (options: SurfaceWindowOptions) => SurfaceWindow;
  Tray: new (icon: string) => {
    setTitle(title: string): void;
    setToolTip(title: string): void;
    setContextMenu(menu: unknown): void;
    destroy(): void;
  };
  Menu: { buildFromTemplate(entries: MenuEntry[]): unknown };
  screen: {
    on?(
      event: "display-added" | "display-removed" | "display-metrics-changed",
      listener: () => void,
    ): unknown;
    removeListener?(
      event: "display-added" | "display-removed" | "display-metrics-changed",
      listener: () => void,
    ): unknown;
    getCursorScreenPoint(): Point;
    getDisplayNearestPoint(point: Point): { workArea: Rectangle; bounds: Rectangle };
  };
  powerMonitor?: {
    on(event: PowerEvent, listener: () => void): unknown;
    removeListener(event: PowerEvent, listener: () => void): unknown;
  };
  app?: {
    getName(): string;
    dock?: { getMenu(): unknown; setMenu(menu: unknown): void };
  };
  dialog?: {
    showMessageBox(options: {
      type: "question";
      message: string;
      detail: string;
      buttons: string[];
      defaultId: number;
      cancelId: number;
      signal: AbortSignal;
    }): Promise<{ response: number }>;
  };
};

const QUIT_PROMPT_LIMIT_MS = 120_000;
const QUIT_FINISH_LIMIT_MS = 20_000;

export function meetingWidgetDisplay(screen: MeetingElectronHost["screen"]) {
  let anchor: Point | undefined;
  return () => {
    const display = screen.getDisplayNearestPoint(anchor ?? screen.getCursorScreenPoint());
    anchor = {
      x: display.bounds.x + Math.round(display.bounds.width / 2),
      y: display.bounds.y + Math.round(display.bounds.height / 2),
    };
    return display;
  };
}
/** Install from the desktop lifecycle after app ready. All account and app navigation
 * callbacks come from the existing trusted shell. No cookie or credentials are copied.
 */
export function bootMeetingDesktopElectron(
  options: Omit<DesktopMeetingOptions, "createSurfaces"> & {
    electron: MeetingElectronHost;
    trayIcon: string;
    /** The host supplies a preload and registers pointer IPC for these windows. */
    createFloatingWindow?(config: SurfaceWindowOptions): SurfaceWindow;
    trayFeed?: Omit<MeetingSurfacesOptions["tray"], "destroy"> & { release(): void };
    backgroundProof?: boolean;
    platform?: string;
    log?(line: string): void;
    /** Opens the meeting link a notice offers to join. */
    openJoinUrl?: MeetingSurfacesOptions["openJoinUrl"];
    /** Whether the client the join link points at is already in a call (see MeetingSurfacesOptions). */
    meetingClientInCall?(joinUrl: string): Promise<boolean>;
    auxiliary?: Pick<MeetingAuxiliaryOptions, "actions" | "isOwnerCurrent">;
  },
) {
  const { electron } = options;
  let sampling: ReturnType<typeof setInterval> | undefined;
  let auxiliary: MeetingAuxiliary | undefined;
  let terminated = false;
  let stopGeometry = () => {};
  let releaseDockMenu: (() => void) | undefined;
  function auxiliarySurfaces() {
    if (terminated || !options.auxiliary) throw new Error("Meeting auxiliary surfaces unavailable");
    auxiliary ??= bootMeetingAuxiliary({
      ...options.auxiliary,
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      createWindow: (config) => new electron.BrowserWindow(config),
      workArea: () =>
        electron.screen.getDisplayNearestPoint(electron.screen.getCursorScreenPoint()).workArea,
      ...(options.backgroundProof === undefined
        ? {}
        : { backgroundProof: options.backgroundProof }),
    });
    return auxiliary;
  }
  function clearAuxiliary() {
    auxiliary?.revoke();
    auxiliary = undefined;
  }
  const desktop = createMeetingDesktop({
    ...options,
    onRevoked() {
      stopGeometry();
      stopSampling();
      clearAuxiliary();
      options.onRevoked?.();
    },
    createSurfaces({
      actions,
      isOwnerCurrent,
      callDetectedFor,
      captureBusy,
      authorizeOffer,
      canAutoStartOffer,
    }) {
      const widgetDisplay = meetingWidgetDisplay(electron.screen);
      const feed = options.trayFeed;
      const tray = feed
        ? {
            setTitle: (title: string) => feed.setTitle(title),
            setContextMenu: (entries: MenuEntry[]) => feed.setContextMenu(entries),
            destroy: () => feed.release(),
          }
        : (() => {
            const native = new electron.Tray(options.trayIcon);
            native.setToolTip("Meeting Notes");
            return {
              setTitle: (title: string) => native.setTitle(title),
              setContextMenu: (entries: MenuEntry[]) =>
                native.setContextMenu(electron.Menu.buildFromTemplate(entries)),
              destroy: () => native.destroy(),
            };
          })();
      const surfaces = bootMeetingSurfaces({
        ...(options.platform === undefined ? {} : { platform: options.platform }),
        ...(electron.app ? { appName: electron.app.getName() } : {}),
        ...(options.log === undefined ? {} : { log: options.log }),
        ...(options.openJoinUrl === undefined ? {} : { openJoinUrl: options.openJoinUrl }),
        meetingClientInCall: async (joinUrl) =>
          callDetectedFor(joinUrl) || ((await options.meetingClientInCall?.(joinUrl)) ?? false),
        createWindow: (config) =>
          options.createFloatingWindow?.(config) ?? new electron.BrowserWindow(config),
        tray,
        actions,
        isOwnerCurrent,
        captureBusy,
        authorizeOffer,
        canAutoStartOffer,
        cursorPoint: () => electron.screen.getCursorScreenPoint(),
        widgetDisplay,
        compactCallOffers: options.compactCallOffers === true,
        readMeetingAppIcon: (key) => readMeetingAppIcon(key, options.platform),
        workArea: () =>
          electron.screen.getDisplayNearestPoint(electron.screen.getCursorScreenPoint()).workArea,
        displayBounds: (point) =>
          electron.screen.getDisplayNearestPoint(point ?? electron.screen.getCursorScreenPoint())
            .bounds,
        ...(options.backgroundProof === undefined
          ? {}
          : { backgroundProof: options.backgroundProof }),
      });
      stopGeometry();
      if (electron.screen.on && electron.screen.removeListener) {
        const events = ["display-added", "display-removed", "display-metrics-changed"] as const;
        const refresh = () => {
          if (!terminated) surfaces.refreshGeometry?.();
        };
        for (const event of events) electron.screen.on(event, refresh);
        stopGeometry = () => {
          for (const event of events) electron.screen.removeListener?.(event, refresh);
        };
      }
      return surfaces;
    },
  });
  const powerListeners = {
    suspend: () => void desktop.systemWillSleep().catch(options.onError),
    resume: desktop.systemDidWake,
    "lock-screen": desktop.lockScreen,
    "unlock-screen": () => void desktop.unlockScreen().catch(options.onError),
  };
  const powerEvents = ["suspend", "resume", "lock-screen", "unlock-screen"] as const;
  for (const event of powerEvents) electron.powerMonitor?.on(event, powerListeners[event]);
  async function askAndFinish(
    dialog: NonNullable<MeetingElectronHost["dialog"]>,
    finish: () => Promise<boolean>,
  ) {
    const prompt = new AbortController();
    let answer: { response: number } | undefined;
    try {
      answer = await waitForQuitWork(
        dialog.showMessageBox({
          type: "question",
          message: "Stop transcribing?",
          detail: `Closing ${electron.app?.getName() ?? "Meeting Notes"} will stop transcription.`,
          buttons: ["Quit", "Cancel"],
          defaultId: 0,
          cancelId: 1,
          signal: prompt.signal,
        }),
        QUIT_PROMPT_LIMIT_MS,
      );
    } finally {
      prompt.abort();
    }
    if (answer?.response !== 0) return false;
    const finished = await waitForQuitWork(
      finish().catch((error: unknown) => {
        options.onError(error instanceof Error ? error : new Error(String(error)));
        return true;
      }),
      QUIT_FINISH_LIMIT_MS,
    );
    return finished ?? true;
  }
  function stopSampling() {
    if (sampling) clearInterval(sampling);
    sampling = undefined;
  }
  return {
    ...desktop,
    get auxiliary() {
      return auxiliarySurfaces();
    },
    installDockMenu() {
      const dock = electron.app?.dock;
      if (options.platform !== "darwin" || !dock || terminated) return;
      if (releaseDockMenu) return releaseDockMenu;
      const previous = dock.getMenu();
      const menu = electron.Menu.buildFromTemplate([
        {
          label: "New Note",
          click: () => {
            if (releaseDockMenu === release)
              void desktop.startFreshRecording().catch(options.onError);
          },
        },
        {
          label: `Open ${electron.app?.getName() ?? "Meeting Notes"}`,
          click: () => {
            if (releaseDockMenu === release) options.openNotes();
          },
        },
        {
          label: "Settings",
          click: () => {
            if (releaseDockMenu === release) options.openSettings();
          },
        },
      ]);
      dock.setMenu(menu);
      const release = () => {
        if (releaseDockMenu !== release) return;
        releaseDockMenu = undefined;
        if (dock.getMenu() === menu) dock.setMenu(previous ?? electron.Menu.buildFromTemplate([]));
      };
      releaseDockMenu = release;
      return release;
    },
    setHotCorner(enabled: boolean) {
      stopSampling();
      desktop.enableHotCorner(enabled);
      if (enabled && desktop.isEnabled()) {
        sampling = setInterval(() => {
          void desktop.sampleCorner(electron.screen.getCursorScreenPoint()).catch(options.onError);
        }, 80);
        sampling.unref();
      }
    },
    async revoke() {
      stopSampling();
      await desktop.revoke();
    },
    confirmQuit(): Promise<boolean> | null {
      if (terminated || !electron.dialog) return null;
      const finish = desktop.finishForQuit();
      return finish ? askAndFinish(electron.dialog, finish) : null;
    },
    async dispose() {
      terminated = true;
      releaseDockMenu?.();
      for (const event of powerEvents)
        electron.powerMonitor?.removeListener(event, powerListeners[event]);
      stopGeometry();
      stopSampling();
      clearAuxiliary();
      await desktop.dispose();
    },
  };
}

export { meetingSettingsAdapter, MEETING_TIMELINE_PREFIX, meetingTimelineLine } from "./desktop.ts";

export { bootMeetingImagePreview, type MeetingImagePreviewOptions } from "./image-preview.ts";

export {
  bootMeetingPermissionSpotlight,
  type MeetingPermissionSpotlightOptions,
} from "./permission-spotlight.ts";

export {
  bootMeetingAuxiliary,
  type MeetingAuxiliary,
  type MeetingAuxiliaryOptions,
  type PermissionKind,
  type PermissionStatuses,
  type MeetingSetupState,
  type PresenceState,
  type PrivacyState,
} from "./auxiliary.ts";

export {
  bootMeetingMenuBar,
  meetingMenuModel,
  type MenuBarEvent,
  type MenuBarEntry,
  type MeetingMenuState,
  type MeetingProvider,
} from "./menubar.ts";
export { createMeetingMenuSession } from "./menubar-session.ts";

export { meetingProviderIcon } from "./provider-icons.ts";
export { meetingAppJoinLink, meetingAppInstalled, openMeetingJoinLink } from "./join-link.ts";

export { readMeetingIdentity } from "./identity.ts";
export { meetingAppEndpoint } from "./app-endpoint.ts";
export type { NotificationSettings } from "./notification-preferences.ts";

export { connectLocalSpeech, type OpenLocalSpeech } from "./meeting-local-stream.ts";

export { type MeetingPreferences } from "./preferences.ts";
