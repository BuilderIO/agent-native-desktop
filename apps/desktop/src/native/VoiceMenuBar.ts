type Phase =
  | "disabled"
  | "ready"
  | "starting"
  | "recording"
  | "transcribing"
  | "inserting"
  | "error";
type Item = { label: string; enabled?: boolean; click?: () => void };
type State = { phase: Phase; enabled: boolean; locked: boolean };
const labels: Record<Phase, string> = {
  disabled: "Paused",
  ready: "Ready to dictate",
  starting: "Preparing microphone",
  recording: "Listening",
  transcribing: "Processing speech",
  inserting: "Writing text",
  error: "Needs attention",
};
export function bootVoiceMenuBar(options: {
  tray: {
    setToolTip(text: string): void;
    setTitle(text: string): void;
    setContextMenu(menu: unknown): void;
    destroy(): void;
  };
  buildMenu(items: Item[]): unknown;
  actions: {
    history(): void;
    settings(): void;
    pause(): Promise<void>;
    resume(): Promise<void>;
    quit(): void;
  };
  onError(error: unknown): void;
}) {
  let disposed = false;
  let pending = false;
  let state: State = { phase: "disabled", enabled: false, locked: false };
  const act = (action: () => void | Promise<void>) => () => {
    if (disposed) return;
    try {
      void Promise.resolve(action()).catch(options.onError);
    } catch (error) {
      options.onError(error);
    }
  };
  const toggle = act(async () => {
    if (pending) return;
    pending = true;
    draw();
    try {
      if (state.enabled) await options.actions.pause();
      else await options.actions.resume();
    } finally {
      pending = false;
      draw();
    }
  });
  const draw = () => {
    if (disposed) return;
    const label =
      state.locked && state.phase === "recording" ? "Recording hands-free" : labels[state.phase];
    options.tray.setToolTip(`Voice: ${label}`);
    options.tray.setTitle(state.phase === "recording" ? "REC" : "");
    options.tray.setContextMenu(
      options.buildMenu([
        { label, enabled: false },
        { label: "Dictation history", click: act(options.actions.history) },
        { label: "Voice settings", click: act(options.actions.settings) },
        {
          label: state.enabled ? "Pause dictation" : "Resume dictation",
          enabled: !pending,
          click: toggle,
        },
        { label: "Quit Voice", click: act(options.actions.quit) },
      ]),
    );
  };
  draw();
  return {
    update(next: State) {
      if (disposed) return;
      state = { ...next };
      draw();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      options.tray.destroy();
    },
  };
}
