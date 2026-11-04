import { desktopRecoveryCopy } from "../i18n/en-US.ts";

// Clips startButtonLabel (app.tsx ~4843): camera mode reads "Start camera recording",
// cloud mode "Start recording"; while a stop finalizes it reads desktopRecoveryCopy.finishing
// and while a start is pending the label is unchanged (the shimmer shows instead).
export type StartLabelMode = "screen" | "screen-camera" | "camera";

// Source recordingStartPending (app.tsx 1254/4253/4446): true from the start click until
// the attempt settles (preparing, countdown or picking a region).
const START_PENDING_PHASES = ["preparing", "countdown", "region"];
// Source recordingInFlight (app.tsx 3234): isRecording || recordingFlowActive || startPending.
const RECORDING_IN_FLIGHT_PHASES = [...START_PENDING_PHASES, "recording", "paused", "stopping"];
// Source recordingStopFinalizing (app.tsx 3768/3824): the recorder handle is gone and the
// stop is being assembled, so the start button shows the finishing label.
const FINALIZING_PHASES = ["stopping"];

export function recorderStartPending(phase: string): boolean {
  return START_PENDING_PHASES.includes(phase);
}

export function recorderRecordingInFlight(phase: string): boolean {
  return RECORDING_IN_FLIGHT_PHASES.includes(phase);
}

export function recorderFinalizing(phase: string): boolean {
  return FINALIZING_PHASES.includes(phase);
}

export function recorderStartLabel(
  stateLabel: string,
  mode: StartLabelMode,
  phase = "idle",
): string {
  if (recorderFinalizing(phase)) return desktopRecoveryCopy.finishing;
  if (recorderStartPending(phase))
    return mode === "camera" ? "Start camera recording" : "Start recording";
  if (stateLabel !== "Start Recording") return stateLabel;
  return mode === "camera" ? "Start camera recording" : "Start recording";
}
