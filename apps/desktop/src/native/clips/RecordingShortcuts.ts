// Source app.tsx `set_custom_shortcuts` (1529-1565): the pause and cancel accelerators are the person's
// saved preferences, registered with their value, not fixed defaults. Restart has no preference.
import type { Preferences } from "./SettingsBackend.ts";

/** Electron accelerators: one or more modifiers then a key. Same shape SettingsHost validates for its own
 *  shortcut rows, so a value the settings window accepted is accepted here. */
const ACCELERATOR = /^(?:(?:Cmd|Ctrl|Alt|Shift|Super|CommandOrControl)\+)+[A-Za-z0-9 ]{1,24}$/;

export const DEFAULT_RECORDING_SHORTCUTS = {
  pause: "Alt+Shift+P",
  restart: "Alt+Shift+R",
  cancel: "Alt+Shift+C",
} as const;

function configured(value: unknown, fallback: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  return text && ACCELERATOR.test(text) ? text : fallback;
}

export interface RecordingShortcuts {
  pause: string;
  restart: string;
  cancel: string;
}

export function recordingShortcuts(preferences: Preferences | undefined): RecordingShortcuts {
  return {
    pause: configured(preferences?.pauseShortcut, DEFAULT_RECORDING_SHORTCUTS.pause),
    restart: DEFAULT_RECORDING_SHORTCUTS.restart,
    cancel: configured(preferences?.cancelShortcut, DEFAULT_RECORDING_SHORTCUTS.cancel),
  };
}
