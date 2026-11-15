import { surfaceStyles } from "./surface-styles.ts";
import {
  configureMeetingPanel,
  meetingPanelOptions,
  type SurfaceWindow,
  type SurfaceWindowOptions,
} from "./surfaces.ts";

type Rect = { x: number; y: number; width: number; height: number };
type SpotlightWindow = SurfaceWindow & {
  setIgnoreMouseEvents(ignore: boolean, options: { forward: boolean }): void;
};
export interface MeetingPermissionSpotlightOptions {
  platform?: string;
  createWindow(options: SurfaceWindowOptions): SpotlightWindow;
  isOwnerCurrent(): boolean;
  backgroundProof?: boolean;
}

/** Settings bounds come from the existing native settings-window watcher. */
export function bootMeetingPermissionSpotlight(options: MeetingPermissionSpotlightOptions) {
  let window: SpotlightWindow | undefined;
  let revision = 0;
  let disposed = false;
  let pending = Promise.resolve();
  const hide = () => {
    revision++;
    if (window && !window.isDestroyed()) window.hide();
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    hide();
    if (window && !window.isDestroyed()) window.destroy();
    window = undefined;
  };
  const current = () => !disposed && options.isOwnerCurrent();
  return {
    async show(display: Rect, settings: (Rect & { frontmost: boolean }) | null): Promise<void> {
      if (!current()) {
        dispose();
        return Promise.resolve();
      }
      hide();
      if (!settings?.frontmost) {
        hide();
        return Promise.resolve();
      }
      if (
        ![...Object.values(display), settings.x, settings.y, settings.width, settings.height].every(
          Number.isFinite,
        ) ||
        display.width < 1 ||
        display.height < 1 ||
        settings.width < 1 ||
        settings.height < 1
      )
        return Promise.reject(new Error("Invalid permission spotlight bounds"));
      const frame = { ...display };
      const left = Math.max(0, settings.x - frame.x);
      const top = Math.max(0, settings.y - frame.y);
      const right = Math.min(frame.width, settings.x + settings.width - frame.x);
      const bottom = Math.min(frame.height, settings.y + settings.height - frame.y);
      if (right <= left || bottom <= top) {
        hide();
        return Promise.resolve();
      }
      const version = ++revision;
      pending = pending
        .catch(() => {})
        .then(async () => {
          if (!current()) {
            dispose();
            return;
          }
          if (version !== revision) return;
          if (!window || window.isDestroyed()) {
            window = options.createWindow({
              ...meetingPanelOptions(options.platform),
              enableLargerThanScreen: true,
              width: 1,
              height: 1,
              show: false,
              frame: false,
              transparent: true,
              focusable: false,
              resizable: false,
              skipTaskbar: true,
              alwaysOnTop: true,
              webPreferences: {
                devTools: false,
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
                webSecurity: true,
                focusOnNavigation: false,
              },
            });
            configureMeetingPanel(window, "pop-up-menu", options.platform);
            window.setFocusable(false);
            window.setIgnoreMouseEvents(true, { forward: true });
            window.webContents.on("will-navigate", (event) => event.preventDefault());
            window.webContents.setWindowOpenHandler?.(() => ({ action: "deny" }));
          }
          const view = window;
          view.setBounds(frame);
          // The page is the shared surface sheet plus this surface's two own rules: the cutout geometry, and the padding reset
          // (the sheet pads the body for card surfaces, and a cutout must start at the window edge). Nothing else is styled here,
          // so the spotlight cannot drift onto its own type scale or palette the way the hand-written block did.
          const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>${surfaceStyles}body{padding:0;overflow:hidden}.cutout{position:absolute;left:${left}px;top:${top}px;width:${right - left}px;height:${bottom - top}px;border-radius:12px;box-shadow:0 0 0 10000px #0007}</style><div class="cutout" aria-hidden="true"></div>`;
          try {
            await view.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
          } catch (error) {
            if (!current()) {
              dispose();
              return;
            }
            if (version !== revision || view.isDestroyed()) return;
            throw error;
          }
          if (!current()) {
            dispose();
            return;
          }
          if (version !== revision || view.isDestroyed()) return;
          if (options.backgroundProof) view.hide();
          else view.showInactive();
        });
      return pending;
    },
    hide,
    revoke: dispose,
    dispose,
  };
}
