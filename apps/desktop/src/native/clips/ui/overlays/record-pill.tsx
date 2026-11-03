import {
  RecordingPlayhead,
  type RecordingPlayheadConfirmChange,
  type RecordingPlayheadIntent,
  type RecordingPlayheadLayout,
} from "./recording-playhead.tsx";
import { LiveWaveform } from "./live-waveform.tsx";
import type { RecordingPlayheadOrientation } from "./recording-playhead-position.ts";

export interface RecordingPillProps {
  elapsedMs: number;
  paused: boolean;
  enabled?: boolean;
  micLevel?: number | null;
  orientation?: RecordingPlayheadOrientation;
  pendingAction?: RecordingPlayheadIntent | "cancel" | null;
  subscribeConfirmation?: (listener: (intent: RecordingPlayheadIntent) => void) => () => void;
  onStop: () => void;
  onTogglePause: () => void;
  onConfirmAction: (intent: RecordingPlayheadIntent) => void;
  onConfirmChange?: (change: RecordingPlayheadConfirmChange) => void;
  onLayoutChange?: (layout: RecordingPlayheadLayout) => void;
  onExpandedChange?: (expanded: boolean) => void;
}

export function RecordingPill({
  elapsedMs,
  paused,
  enabled = true,
  micLevel = null,
  orientation,
  pendingAction,
  subscribeConfirmation,
  onStop,
  onTogglePause,
  onConfirmAction,
  onConfirmChange,
  onLayoutChange,
  onExpandedChange,
}: RecordingPillProps) {
  return (
    <RecordingPlayhead
      elapsedMs={elapsedMs}
      paused={paused}
      enabled={enabled}
      {...(pendingAction !== undefined ? { pendingAction } : {})}
      {...(orientation !== undefined ? { orientation } : {})}
      meter={<LiveWaveform level={micLevel} dimmed={paused || !enabled} />}
      labels={{
        controls: "Recording controls",
        stop: "Stop and save",
        pause: "Pause",
        resume: "Resume",
        pauseShortcut: "Pause (⌥⇧P)",
        resumeShortcut: "Resume (⌥⇧P)",
        restart: "Restart recording",
        restartShortcut: "Restart (⌥⇧R)",
        delete: "Discard recording",
        deleteShortcut: "Discard (⌥⇧C)",
        restartQuestion: "Start a new recording?",
        deleteQuestion: (ms) => {
          const total = Math.max(0, Math.round(ms / 1000));
          return `Discard ${total < 60 ? `${total} sec` : `${Math.round(total / 60)} min`}?`;
        },
        restartConfirm: "Restart",
        deleteConfirm: "Discard",
        resumeConfirm: "Resume",
      }}
      {...(subscribeConfirmation !== undefined ? { subscribeConfirmation } : {})}
      onStop={onStop}
      onTogglePause={onTogglePause}
      onConfirmAction={onConfirmAction}
      {...(onConfirmChange !== undefined ? { onConfirmChange } : {})}
      {...(onLayoutChange !== undefined ? { onLayoutChange } : {})}
      {...(onExpandedChange !== undefined ? { onExpandedChange } : {})}
    />
  );
}
