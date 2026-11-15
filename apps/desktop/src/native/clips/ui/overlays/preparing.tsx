// Current Clips app Preparing overlay (overlays/preparing.tsx, main.tsx "preparing", src-tauri clips::show_preparing):
// the full-monitor "Preparing recording" spinner shown while a recording starts, before the countdown.
export function Preparing() {
  return (
    <div className="countdown-root preparing-root">
      <div className="preparing-content" role="status" aria-live="polite">
        <span className="preparing-label">Preparing recording</span>
        <div className="preparing-spinner" aria-hidden="true" />
      </div>
    </div>
  );
}
