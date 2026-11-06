// Recording lifetime as a pure state machine (orchestrator 11/6: RecorderHost is the most-churned desktop file
// and nothing tested recording lifetime). No Electron or DOM here, so every transition is testable; the host
// sends events and reads `state`/`active`.
export type RecordingState =
  | "idle"
  | "prepared"
  | "countdown"
  | "recording"
  | "paused"
  | "stopping"
  | "finishing"
  | "uploading"
  | "complete"
  | "failed";

export type RecordingEvent =
  | "prepare"
  | "countdown"
  | "recording"
  | "paused"
  | "resumed"
  | "stopping"
  | "finishing"
  | "uploading"
  | "complete"
  | "failed"
  | "discard"
  | "idle";

/** States where a recording exists and the floating controls own the interaction. */
const ACTIVE: ReadonlySet<RecordingState> = new Set(["recording", "paused", "stopping"]);

/** The one legal move out of each state, per event. A missing entry is an illegal transition, never a guess. */
const TRANSITIONS: Record<RecordingState, Partial<Record<RecordingEvent, RecordingState>>> = {
  idle: { prepare: "prepared", countdown: "countdown" },
  // Source app.tsx: a start attempt can be cancelled before capture begins, and the countdown can be reached
  // directly when the mode skips source picking.
  // The port may skip the countdown (the page offers "skip"), so a recording can start from prepared too.
  prepared: { countdown: "countdown", recording: "recording", discard: "idle", idle: "idle" },
  countdown: { recording: "recording", discard: "prepared", idle: "idle", failed: "failed" },
  recording: { paused: "paused", stopping: "stopping", finishing: "finishing", failed: "failed" },
  paused: { resumed: "recording", stopping: "stopping", finishing: "finishing", failed: "failed" },
  stopping: { finishing: "finishing", failed: "failed" },
  finishing: { uploading: "uploading", complete: "complete", failed: "failed" },
  uploading: { complete: "complete", failed: "failed" },
  complete: { discard: "idle", idle: "idle", prepare: "prepared" },
  failed: { discard: "idle", idle: "idle", prepare: "prepared" },
};

export interface RecordingLifetime {
  readonly state: RecordingState;
  /** Source app.tsx: "recordingInFlight" - the controls own the interaction while true. */
  readonly active: boolean;
  readonly discarded: number;
  /** Applies an event. Returns the new state, or null when the event is illegal from here. */
  send(event: RecordingEvent): RecordingState | null;
}

export function createRecordingLifetime(initial: RecordingState = "idle"): RecordingLifetime {
  // Mirrors the source's `recordingFlowGate` cancel: an illegal event changes nothing and returns null, so a
  // caller can tell "ignored" from "moved" without throwing.
  let state = initial;
  let discarded = 0;
  return {
    get state() {
      return state;
    },
    get active() {
      return ACTIVE.has(state);
    },
    get discarded() {
      return discarded;
    },
    send(event) {
      if (event === "discard") discarded++;
      const next = TRANSITIONS[state][event];
      if (!next) return null;
      state = next;
      return state;
    },
  };
}
