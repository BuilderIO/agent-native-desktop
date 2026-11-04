// Clips startButtonLabel (templates/clips/desktop/src/app.tsx ~4843): camera mode reads
// "Start camera recording", cloud mode "Start recording". The engine sets #start-label to
// "Start Recording" when idle, so map that idle value to the source's mode-specific label.
export type StartLabelMode = "screen" | "screen-camera" | "camera";

export function recorderStartLabel(stateLabel: string, mode: StartLabelMode): string {
  if (stateLabel !== "Start Recording") return stateLabel;
  return mode === "camera" ? "Start camera recording" : "Start recording";
}
