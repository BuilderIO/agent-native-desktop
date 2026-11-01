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
  setFocusable(value: boolean): void;
  setIgnoreMouseEvents(value: boolean): void;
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
  webPreferences: {
    nodeIntegration: false;
    contextIsolation: true;
    sandbox: true;
    webSecurity: true;
  };
};
export type StatusWindowFactory = (options: StatusWindowOptions) => StatusWindow;

const voiceText: Partial<Record<VoiceStatus, string>> = {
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
function documentFor(label: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>html,body{margin:0;background:transparent;color:#fff;font:13px -apple-system,BlinkMacSystemFont,sans-serif}.status{box-sizing:border-box;height:42px;display:flex;align-items:center;gap:9px;padding:0 14px;border:1px solid #555;border-radius:12px;background:#222;box-shadow:0 4px 12px #0003}.dot{width:8px;height:8px;border-radius:50%;background:#f36a67;flex:none}</style></head><body><div class="status" role="status"><span class="dot" aria-hidden="true"></span><span>${escapeHtml(label)}</span></div></body></html>`;
}

/** Uses fixed local content only; no page scripts, external resources, or window focus. */
export function createStatusOverlay(options: {
  createWindow: StatusWindowFactory;
  backgroundProof?: boolean;
}) {
  let voice: VoiceStatus = "disabled";
  let meeting: MeetingStatus = "disabled";
  let window: StatusWindow | undefined;
  let disposed = false;
  let generation = 0;
  let pending: Promise<void> = Promise.resolve();
  function currentWindow(): StatusWindow {
    if (window && !window.isDestroyed()) return window;
    window = options.createWindow({
      width: 230,
      height: 42,
      show: false,
      frame: false,
      transparent: true,
      focusable: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });
    window.setFocusable(false);
    window.setIgnoreMouseEvents(true);
    return window;
  }
  function update(): Promise<void> {
    if (disposed) return Promise.resolve();
    const version = ++generation;
    const label = voiceText[voice] ?? meetingText[meeting];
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
          `data:text/html;charset=utf-8,${encodeURIComponent(documentFor(label))}`,
        );
        if (disposed || version !== generation || target.isDestroyed()) return;
        if (options.backgroundProof) target.hide();
        else target.showInactive();
      });
    pending = work;
    return work;
  }
  return {
    setVoice(state: VoiceStatus) {
      voice = state;
      return update();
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
