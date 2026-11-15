import { surfaceStyles } from "./surface-styles.ts";
import {
  configureMeetingPanel,
  meetingPanelOptions,
  type SurfaceWindow,
  type SurfaceWindowOptions,
} from "./surfaces.ts";

const maxInlinePNGBytes = 480 * 1024;

type Bounds = { x: number; y: number; width: number; height: number };
type PreviewImage = {
  isEmpty(): boolean;
  resize(size: { width: number; height: number; quality: "good" }): PreviewImage;
  toPNG(): Uint8Array;
};
type PreviewWindow = SurfaceWindow & {
  webContents: SurfaceWindow["webContents"] & {
    executeJavaScript(script: string): Promise<unknown>;
  };
  setIgnoreMouseEvents(ignore: boolean, options: { forward: boolean }): void;
  setContentProtection(value: boolean): void;
};
export interface MeetingImagePreviewOptions {
  platform?: string;
  createWindow(options: SurfaceWindowOptions): PreviewWindow;
  workArea(anchor: Bounds): Bounds;
  isOwnerCurrent(): boolean;
  backgroundProof?: boolean;
  nativeImage?: { createFromBuffer(bytes: Buffer): PreviewImage };
}

/** The host supplies its own captured PNG bytes, never a URL or a filesystem path. */
export function bootMeetingImagePreview(options: MeetingImagePreviewOptions) {
  let window: PreviewWindow | undefined;
  let disposed = false;
  let revision = 0;
  let pending = Promise.resolve();
  const current = () => !disposed && options.isOwnerCurrent();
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
  return {
    async show(png: Uint8Array, anchor: Bounds): Promise<void> {
      if (!current()) {
        dispose();
        return Promise.resolve();
      }
      hide();
      const bytes = Buffer.from(png);
      if (
        bytes.length < 33 ||
        bytes.length > 10 * 1024 * 1024 ||
        !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
        bytes.readUInt32BE(8) !== 13 ||
        bytes.toString("ascii", 12, 16) !== "IHDR"
      )
        return Promise.reject(new Error("A local PNG preview is required"));
      const naturalWidth = bytes.readUInt32BE(16);
      const naturalHeight = bytes.readUInt32BE(20);
      if (
        naturalWidth < 1 ||
        naturalWidth > 8192 ||
        naturalHeight < 1 ||
        naturalHeight > 8192 ||
        !Object.values(anchor).every(Number.isFinite) ||
        anchor.width < 0 ||
        anchor.height < 0
      )
        return Promise.reject(new Error("Invalid preview dimensions"));
      const version = ++revision;
      const snapshot = { ...anchor };
      pending = pending
        .catch(() => {})
        .then(async () => {
          if (!current()) {
            dispose();
            return;
          }
          if (version !== revision) return;
          const area = options.workArea(snapshot);
          if (!Object.values(area).every(Number.isFinite) || area.width < 1 || area.height < 1)
            throw new Error("Preview display is unavailable");
          const right = Math.max(0, area.x + area.width - snapshot.x - snapshot.width - 8);
          const left = Math.max(0, snapshot.x - area.x - 8);
          const scale = Math.min(
            1,
            Math.max(right, left) / naturalWidth,
            area.width / naturalWidth,
            area.height / naturalHeight,
          );
          if (scale <= 0) {
            hide();
            return;
          }
          const width = Math.max(1, Math.floor(naturalWidth * scale));
          const height = Math.max(1, Math.floor(naturalHeight * scale));
          let rendered = bytes;
          if (bytes.length > maxInlinePNGBytes) {
            const image = options.nativeImage?.createFromBuffer(bytes);
            if (!image || image.isEmpty())
              throw new Error("Native image resizing required for this preview");
            let pixelWidth = width,
              pixelHeight = height;
            for (let attempt = 0; attempt < 16; attempt++) {
              rendered = Buffer.from(
                image.resize({ width: pixelWidth, height: pixelHeight, quality: "good" }).toPNG(),
              );
              if (rendered.length <= maxInlinePNGBytes) break;
              pixelWidth = Math.max(1, Math.floor(pixelWidth * 0.75));
              pixelHeight = Math.max(1, Math.floor(pixelHeight * 0.75));
            }
            if (rendered.length > maxInlinePNGBytes) throw new Error("Preview image is too large");
          }
          const source = rendered.toString("base64");
          const x = right >= left ? snapshot.x + snapshot.width + 8 : snapshot.x - width - 8;
          if (!window || window.isDestroyed()) {
            window = options.createWindow({
              ...meetingPanelOptions(options.platform),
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
            configureMeetingPanel(window, "floating", options.platform);
            window.setFocusable(false);
            window.setIgnoreMouseEvents(true, { forward: true });
            window.setContentProtection(true);
            window.webContents.setWindowOpenHandler?.(() => ({ action: "deny" }));
            window.webContents.on("will-navigate", (event) => event.preventDefault());
          }
          const view = window;
          view.setBounds({
            x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
            y: Math.max(
              area.y,
              Math.min(snapshot.y + snapshot.height - height, area.y + area.height - height),
            ),
            width,
            height,
          });
          const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>${surfaceStyles}body{padding:0;overflow:hidden}img{display:block;width:100%;height:100%;object-fit:contain;border-radius:12px}</style><img alt="Note preview" src="data:image/png;base64,${source}">`;
          try {
            await view.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
            if (!current()) {
              dispose();
              return;
            }
            if (version !== revision || view.isDestroyed()) return;
            const decoded = await view.webContents.executeJavaScript(
              "document.querySelector('img').decode().then(() => true, () => false)",
            );
            if (decoded !== true) throw new Error("Preview image could not be decoded");
          } catch {
            if (!current()) {
              dispose();
              return;
            }
            if (version !== revision || view.isDestroyed()) return;
            view.hide();
            throw new Error("Could not display note preview");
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
