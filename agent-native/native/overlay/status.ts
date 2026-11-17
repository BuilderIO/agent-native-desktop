import { surfaceStyles } from "../meetings/surface-styles.ts";
import {
  createVoiceOverlayControls,
  type VoiceControlAction,
  type VoiceControlWindow,
} from "./voice-controls.ts";
export type VoiceStatus =
  | "disabled"
  | "ready"
  | "starting"
  | "recording"
  | "transcribing"
  | "inserting"
  | "error";
export type MeetingStatus = "disabled" | "ready" | "starting" | "recording" | "stopping" | "error";
export interface StatusWindow {
  webContents?: { executeJavaScript(code: string): Promise<unknown> } & Partial<
    Omit<VoiceControlWindow["webContents"], "executeJavaScript">
  >;
  getBounds?(): { x: number; y: number; width: number; height: number };
  setFocusable(value: boolean): void;
  setIgnoreMouseEvents(value: boolean): void;
  setAlwaysOnTop?(value: boolean, level?: string): void;
  setVisibleOnAllWorkspaces?(
    value: boolean,
    options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean },
  ): void;
  setFullScreenable?(value: boolean): void;
  showInactive(): void;
  hide(): void;
  loadURL(url: string): Promise<unknown>;
  isDestroyed(): boolean;
  destroy(): void;
}
export type StatusWindowOptions = {
  width: number;
  height: number;
  show: false;
  frame: false;
  transparent: true;
  focusable: false;
  resizable: false;
  skipTaskbar: true;
  alwaysOnTop: true;
  hasShadow: false;
  movable: false;
  type?: "panel";
  hiddenInMissionControl?: true;
  acceptFirstMouse?: true;
  webPreferences: {
    nodeIntegration: false;
    contextIsolation: true;
    sandbox: true;
    webSecurity: true;
  };
};
export type StatusWindowFactory = (options: StatusWindowOptions) => StatusWindow;

const voiceText: Partial<Record<VoiceStatus, string>> = {
  ready: "Ready to dictate",
  starting: "Preparing microphone",
  error: "Dictation failed. Hold your shortcut to retry",
  recording: "Recording voice",
  transcribing: "Transcribing voice",
  inserting: "Inserting text",
};
const meetingText: Partial<Record<MeetingStatus, string>> = {
  recording: "Recording meeting",
  stopping: "Finishing meeting",
};
function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );
}
function documentFor(label: string, listening = false): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>${surfaceStyles}body{padding:0}.status{position:absolute;bottom:0;left:50%;transform:translateX(-50%);width:360px;max-width:100%;box-sizing:border-box;height:42px;display:flex;align-items:center;gap:9px;padding:0 14px;border:1px solid #555;border-radius:12px;background:#222;box-shadow:0 4px 12px #0003}.dot{width:8px;height:8px;border-radius:50%;background:#f36a67;flex:none}progress{width:48px;height:8px;accent-color:#f36a67} .status span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}</style></head><body><div class="status" role="status"><span class="dot" aria-hidden="true"></span><span>${escapeHtml(label)}</span>${listening ? '<progress aria-label="Microphone level" max="1" value="0"></progress>' : ""}</div></body></html>`;
}

export {
  centeredOverlayX,
  overlayWorkArea,
  type OverlayRect,
  type OverlayScreen,
} from "./bounds.ts";

/** Uses fixed local content only; no page scripts, external resources, or window focus. */
export function createStatusOverlay(options: {
  createWindow: StatusWindowFactory;
  backgroundProof?: boolean;
  renderVoiceDocument?: (state: {
    phase: VoiceStatus;
    locked: boolean;
    level: number;
    message?: string;
    actionUrls?: Partial<Record<VoiceControlAction, string>>;
  }) => string;
  platform?: NodeJS.Platform;
}) {
  let voice: VoiceStatus = "disabled";
  let voiceMessage: string | undefined;
  let meeting: MeetingStatus = "disabled";
  let locked = false;
  let window: StatusWindow | undefined;
  let disposed = false;
  let generation = 0;
  let pending: Promise<void> = Promise.resolve();
  function currentWindow(): StatusWindow {
    if (window && !window.isDestroyed()) return window;
    window = options.createWindow({
      width: options.renderVoiceDocument ? 440 : 360,
      height: options.renderVoiceDocument ? 300 : 42,
      show: false,
      frame: false,
      transparent: true,
      focusable: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // Original: hasShadow:!1, type panel, hiddenInMissionControl (main/index.js:220936-220957).
      hasShadow: false,
      movable: false,
      ...(options.platform === "darwin"
        ? { type: "panel" as const, hiddenInMissionControl: true as const }
        : {}),
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });
    window.setFocusable(false);
    window.setIgnoreMouseEvents(true);
    // Original keeps the indicator above fullscreen apps on every Space
    // (main/index.js:220956-220962).
    window.setAlwaysOnTop?.(true, "screen-saver");
    window.setFullScreenable?.(false);
    if (options.platform === "darwin")
      window.setVisibleOnAllWorkspaces?.(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    return window;
  }
  function update(): Promise<void> {
    if (disposed) return Promise.resolve();
    const version = ++generation;
    const label =
      (voice === "recording" && locked ? "Recording hands-free" : undefined) ??
      (voice !== "ready" ? voiceText[voice] : undefined) ??
      meetingText[meeting] ??
      voiceText[voice];
    if (!label) {
      if (window && !window.isDestroyed()) window.hide();
      return pending;
    }
    const work = pending
      .catch(() => {})
      .then(async () => {
        if (disposed || version !== generation) return;
        const target = currentWindow();
        await target.loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent(
            options.renderVoiceDocument &&
              voice !== "disabled" &&
              !(voice === "ready" && meetingText[meeting])
              ? options.renderVoiceDocument({
                  phase: voice,
                  locked,
                  level: 0,
                  ...(voice === "error" && voiceMessage ? { message: voiceMessage } : {}),
                })
              : documentFor(label, voice === "recording"),
          )}`,
        );
        if (disposed || version !== generation || target.isDestroyed()) return;
        if (options.backgroundProof) target.hide();
        else target.showInactive();
      });
    pending = work;
    return work;
  }
  return {
    setVoice(state: VoiceStatus, message?: string) {
      voice = state;
      voiceMessage = message;
      return update();
    },
    setVoiceLocked(value: boolean) {
      locked = value;
      return update();
    },
    async setVoiceLevel(value: number) {
      if (!Number.isFinite(value) || disposed || voice !== "recording") return;
      const version = generation;
      await pending.catch(() => {});
      const target = window;
      if (
        disposed ||
        version !== generation ||
        voice !== "recording" ||
        !target ||
        target.isDestroyed()
      )
        return;
      const level = Math.max(0, Math.min(1, value));
      // The pill scales its bars with --audio-scale (VoicePill.tsx), so the live
      // level must write that variable, not a separate --voice-level.
      await target.webContents?.executeJavaScript(
        `document.querySelector('progress')?.setAttribute('value', '${level}');document.querySelector('.voice-pill__wave')?.style.setProperty('--audio-scale', '${Math.max(1, 5 * level)}')`,
      );
    },
    setMeeting(state: MeetingStatus) {
      meeting = state;
      return update();
    },
    getWindow() {
      return window && !window.isDestroyed() ? window : undefined;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      generation++;
      if (window && !window.isDestroyed()) {
        window.hide();
        window.destroy();
      }
      void pending.catch(() => {});
    },
  };
}

/** A dictation-owned window: other products cannot replace or hide its content. */
export function createVoiceStatusOverlay(
  options: Parameters<typeof createStatusOverlay>[0] & {
    controls?: Parameters<typeof createVoiceOverlayControls>[0];
  },
) {
  const controls = options.controls ? createVoiceOverlayControls(options.controls) : undefined;
  let version = 0;
  const overlay = createStatusOverlay({
    ...options,
    createWindow(config) {
      const target = options.createWindow({
        ...config,
        ...(controls && options.platform === "darwin" ? { acceptFirstMouse: true as const } : {}),
      });
      if (controls) {
        if (
          !target.getBounds ||
          !target.webContents?.on ||
          !target.webContents.removeListener ||
          !target.webContents.setWindowOpenHandler
        )
          throw new Error("Voice controls unavailable");
        controls.attach(target as VoiceControlWindow);
      }
      return target;
    },
    ...(options.renderVoiceDocument
      ? {
          renderVoiceDocument: (state: {
            phase: VoiceStatus;
            locked: boolean;
            level: number;
            message?: string;
          }) => {
            const actionUrls = controls?.document(state.phase, state.locked);
            return options.renderVoiceDocument!({
              ...state,
              ...(actionUrls ? { actionUrls } : {}),
            });
          },
        }
      : {}),
  });
  async function update(work: () => Promise<void>) {
    const current = ++version;
    controls?.invalidate();
    try {
      await work();
      if (current === version && !options.backgroundProof) await controls?.arm();
    } catch (error) {
      if (current === version) controls?.invalidate();
      throw error;
    }
  }
  return {
    setVoice: (state: VoiceStatus, message?: string) =>
      update(() => overlay.setVoice(state, message)),
    setVoiceLocked: (value: boolean) => update(() => overlay.setVoiceLocked(value)),
    setVoiceLevel: overlay.setVoiceLevel,
    getWindow: overlay.getWindow,
    async dispose() {
      version++;
      controls?.dispose();
      await overlay.dispose();
    },
  };
}
