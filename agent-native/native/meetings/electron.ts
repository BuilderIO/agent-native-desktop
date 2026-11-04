import {
  bootMeetingAuxiliary,
  type MeetingAuxiliaryOptions,
  type MeetingAuxiliary,
} from "./auxiliary.ts";
import { createMeetingDesktop, type DesktopMeetingOptions } from "./desktop.ts";
import {
  bootMeetingSurfaces,
  type MenuEntry,
  type SurfaceWindow,
  type SurfaceWindowOptions,
  type MeetingSurfacesOptions,
} from "./surfaces.ts";

type Rectangle = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
export type MeetingElectronHost = {
  Notification?: {
    new (options: { title: string; body: string; silent: boolean }): {
      on(event: "click" | "failed", callback: () => void): unknown;
      show(): void;
      close(): void;
    };
    isSupported(): boolean;
  };
  BrowserWindow: new (options: SurfaceWindowOptions) => SurfaceWindow;
  Tray: new (icon: string) => {
    setTitle(title: string): void;
    setToolTip(title: string): void;
    setContextMenu(menu: unknown): void;
    destroy(): void;
  };
  Menu: { buildFromTemplate(entries: MenuEntry[]): unknown };
  screen: {
    getCursorScreenPoint(): Point;
    getDisplayNearestPoint(point: Point): { workArea: Rectangle; bounds: Rectangle };
  };
};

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
    trayFeed?: Omit<MeetingSurfacesOptions["tray"], "destroy"> & { release(): void };
    backgroundProof?: boolean;
    platform?: string;
    auxiliary?: Pick<MeetingAuxiliaryOptions, "actions" | "isOwnerCurrent">;
  },
) {
  const { electron } = options;
  let sampling: ReturnType<typeof setInterval> | undefined;
  let auxiliary: MeetingAuxiliary | undefined;
  let terminated = false;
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
    onState(state) {
      const active = state === "recording" || state === "stopping";
      if (options.auxiliary && (active || auxiliary)) {
        void (active ? auxiliarySurfaces() : auxiliary)
          ?.showListening({ active })
          .catch((error) => {
            try {
              options.onError(
                error instanceof Error ? error : new Error("Listening notice unavailable"),
              );
            } catch {
              /* Reporting must not reject a lifecycle callback. */
            }
          });
      }
      options.onState?.(state);
    },
    onRevoked() {
      stopSampling();
      clearAuxiliary();
      options.onRevoked?.();
    },
    createSurfaces({ actions, isOwnerCurrent }) {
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
      return bootMeetingSurfaces({
        ...(options.platform === undefined ? {} : { platform: options.platform }),
        createWindow: (config) => new electron.BrowserWindow(config),
        tray,
        ...(electron.Notification
          ? {
              notifications: {
                show(title: string, start: () => void) {
                  const Notification = electron.Notification!;
                  let notification: InstanceType<typeof Notification> | undefined;
                  let active = true;
                  const report = () => {
                    if (active && isOwnerCurrent())
                      options.onError(new Error("Meeting notification unavailable"));
                  };
                  try {
                    if (!Notification.isSupported()) throw new Error("Unavailable");
                    notification = new Notification({
                      title: "Take meeting notes?",
                      body: title.slice(0, 500),
                      silent: true,
                    });
                    notification.on("click", () => {
                      if (active && isOwnerCurrent()) start();
                    });
                    notification.on("failed", report);
                    notification.show();
                  } catch {
                    report();
                  }
                  return {
                    close() {
                      active = false;
                      try {
                        notification?.close();
                      } catch {
                        /* Invalidated before native teardown. */
                      }
                    },
                  };
                },
              },
            }
          : {}),
        actions,
        isOwnerCurrent,
        cursorPoint: () => electron.screen.getCursorScreenPoint(),
        widgetDisplay,
        compactCallOffers: options.compactCallOffers === true,
        workArea: () =>
          electron.screen.getDisplayNearestPoint(electron.screen.getCursorScreenPoint()).workArea,
        displayBounds: () =>
          electron.screen.getDisplayNearestPoint(electron.screen.getCursorScreenPoint()).bounds,
        ...(options.backgroundProof === undefined
          ? {}
          : { backgroundProof: options.backgroundProof }),
      });
    },
  });
  function stopSampling() {
    if (sampling) clearInterval(sampling);
    sampling = undefined;
  }
  return {
    ...desktop,
    get auxiliary() {
      return auxiliarySurfaces();
    },
    /** Off until the user explicitly enables it. Polling never reads another app. */
    setHotCorner(enabled: boolean) {
      stopSampling();
      desktop.enableHotCorner(enabled);
      if (enabled && desktop.isEnabled()) {
        sampling = setInterval(() => {
          void desktop
            .sampleCorner(electron.screen.getCursorScreenPoint(), Date.now())
            .catch(options.onError);
        }, 250);
        sampling.unref();
      }
    },
    async revoke() {
      stopSampling();
      await desktop.revoke();
    },
    async dispose() {
      terminated = true;
      stopSampling();
      clearAuxiliary();
      await desktop.dispose();
    },
  };
}

export { meetingSettingsAdapter } from "./desktop.ts";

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

export { readMeetingIdentity } from "./identity.ts";

export { type MeetingPreferences } from "./preferences.ts";
