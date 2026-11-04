// Clips startButtonLabel (app.tsx ~4843): camera mode reads "Start camera recording",
// cloud mode "Start recording". While a start is pending the source keeps that label and
// shows the shimmer, so the engine's transient "Preparing…" must not reach the button.
export type StartLabelMode = "screen" | "screen-camera" | "camera";

// Source recordingStartPending (app.tsx 1254/4253/4446): true from the start click until
// the attempt settles (preparing, countdown or picking a region).
const START_PENDING_PHASES = ["preparing", "countdown", "region"];
// Source recordingInFlight (app.tsx 3234): isRecording || recordingFlowActive || startPending.
const RECORDING_IN_FLIGHT_PHASES = [...START_PENDING_PHASES, "recording", "paused", "stopping"];

export function recorderStartPending(phase: string): boolean {
  return START_PENDING_PHASES.includes(phase);
}

export function recorderRecordingInFlight(phase: string): boolean {
  return RECORDING_IN_FLIGHT_PHASES.includes(phase);
}

export function recorderStartLabel(
  stateLabel: string,
  mode: StartLabelMode,
  startPending = false,
): string {
  if (!startPending && stateLabel !== "Start Recording") return stateLabel;
  return mode === "camera" ? "Start camera recording" : "Start recording";
}
