import "./voice.css";

export type VoiceOverlayProps = {
  phase: "disabled" | "ready" | "starting" | "recording" | "transcribing" | "inserting" | "error";
  locked?: boolean;
  level?: number;
  partial?: string;
  error?: string | null;
  onRetry?: () => void;
  onCancel?: () => void;
};

export function VoiceOverlay({
  phase,
  locked = false,
  level = 0,
  partial,
  error,
  onRetry,
  onCancel,
}: VoiceOverlayProps) {
  const label =
    phase === "disabled"
      ? "Dictation is off"
      : phase === "starting"
        ? "Preparing microphone"
        : phase === "inserting"
          ? "Inserting text"
          : phase === "ready"
            ? "Ready to dictate"
            : phase === "recording"
              ? locked
                ? "Recording hands-free"
                : "Recording"
              : phase === "transcribing"
                ? "Transcribing"
                : "Dictation failed";
  return (
    <div
      className={`voice-overlay voice-overlay--${phase}`}
      role={phase === "error" ? "alert" : "status"}
      aria-live={phase === "error" ? "assertive" : "polite"}
    >
      <div className="voice-overlay__heading">
        <span className="voice-overlay__dot" aria-hidden="true" />
        <strong>{label}</strong>
      </div>
      {phase === "recording" && (
        <progress
          aria-label="Microphone level"
          max={1}
          value={Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0}
        />
      )}
      {phase === "error" && (
        <p>{error || "Your speech could not be transcribed. Try again or cancel."}</p>
      )}
      {phase !== "error" && partial && <p className="voice-overlay__partial">{partial}</p>}
      {phase === "error" && (onRetry || onCancel) && (
        <div className="voice-overlay__actions">
          {onRetry && (
            <button type="button" onClick={onRetry}>
              Retry
            </button>
          )}
          {onCancel && (
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      )}
    </div>
  );
}
