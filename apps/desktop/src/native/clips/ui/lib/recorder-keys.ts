/**
 * Source lib/recorder-shortcuts.ts `recorderShortcutAction`: while a recording is running (or paused),
 * Escape stops it; when one of the pill's own confirmations is open, Escape only dismisses that
 * confirmation, so a stray Escape cannot throw a recording away.
 */
export type PillEscapeAction = "confirm" | "stop";

export function pillEscapeAction(confirmOpen: boolean, enabled: boolean): PillEscapeAction | null {
  if (!enabled) return null;
  return confirmOpen ? "confirm" : "stop";
}
