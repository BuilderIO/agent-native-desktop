import { createMeetingDesktop, type DesktopMeetingOptions } from "./desktop.ts";
import {
  bootMeetingSurfaces,
  type MenuEntry,
  type SurfaceWindow,
  type SurfaceWindowOptions,
} from "./surfaces.ts";

type Rectangle = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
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
    getCursorScreenPoint(): Point;
    getDisplayNearestPoint(point: Point): { workArea: Rectangle };
  };
};
/** Install from the desktop lifecycle after app ready. All account and app navigation
 * callbacks come from the existing trusted shell. No cookie or credentials are copied.
 */
export function bootMeetingDesktopElectron(
  options: Omit<DesktopMeetingOptions, "createSurfaces"> & {
    electron: MeetingElectronHost;
    trayIcon: string;
    backgroundProof?: boolean;
  },
) {
  const { electron } = options;
  let sampling: ReturnType<typeof setInterval> | undefined;
  const desktop = createMeetingDesktop({
    ...options,
    onRevoked() {
      stopSampling();
      options.onRevoked?.();
    },
    createSurfaces({ actions, isOwnerCurrent }) {
      const tray = new electron.Tray(options.trayIcon);
      tray.setToolTip("Meeting Notes");
      return bootMeetingSurfaces({
        createWindow: (config) => new electron.BrowserWindow(config),
        tray: {
          setTitle: (title) => tray.setTitle(title),
          setContextMenu: (entries) =>
            tray.setContextMenu(electron.Menu.buildFromTemplate(entries)),
          destroy: () => tray.destroy(),
        },
        actions,
        isOwnerCurrent,
        workArea: () =>
          electron.screen.getDisplayNearestPoint(electron.screen.getCursorScreenPoint()).workArea,
        backgroundProof: options.backgroundProof,
      });
    },
  });
  function stopSampling() {
    if (sampling) clearInterval(sampling);
    sampling = undefined;
  }
  return {
    ...desktop,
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
      stopSampling();
      await desktop.dispose();
    },
  };
}

export { bootMeetingImagePreview, type MeetingImagePreviewOptions } from "./image-preview.ts";

export {
  bootMeetingPermissionSpotlight,
  type MeetingPermissionSpotlightOptions,
} from "./permission-spotlight.ts";
