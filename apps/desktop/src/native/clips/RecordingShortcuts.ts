// Source app.tsx `set_custom_shortcuts` (1529-1565) plus shortcuts.rs defaults: pause, cancel and the
// start/stop accelerator are the person's saved preferences when set, else the source defaults.
// The popover accelerator has NO default in the source, so it is registered only when saved.
import type { Preferences } from "./SettingsBackend.ts";

/** Electron accelerators: one or more modifiers then a key. Same shape SettingsHost validates for its own
 *  shortcut rows, so a value the settings window accepted is accepted here. */
const ACCELERATOR = /^(?:(?:Cmd|Ctrl|Alt|Shift|Super|CommandOrControl)\+)+[A-Za-z0-9 ]{1,24}$/;

export const DEFAULT_RECORDING_SHORTCUTS = {
  pause: "Alt+Shift+P",
  restart: "Alt+Shift+R",
  cancel: "Alt+Shift+C",
  record: "CommandOrControl+Shift+L",
} as const;

function saved(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text && ACCELERATOR.test(text) ? text : null;
}

function configured(value: unknown, fallback: string): string {
  return saved(value) ?? fallback;
}

export interface RecordingShortcuts {
  pause: string;
  restart: string;
  cancel: string;
  /** Start/stop accelerator: the saved value, else the source default. */
  record: string;
  /** Popover accelerator: only when the person saved one (the source has no default here). */
  popover: string | null;
}

export function recordingShortcuts(preferences: Preferences | undefined): RecordingShortcuts {
  return {
    pause: configured(preferences?.pauseShortcut, DEFAULT_RECORDING_SHORTCUTS.pause),
    restart: DEFAULT_RECORDING_SHORTCUTS.restart,
    cancel: configured(preferences?.cancelShortcut, DEFAULT_RECORDING_SHORTCUTS.cancel),
    record: configured(preferences?.recordShortcut, DEFAULT_RECORDING_SHORTCUTS.record),
    popover: saved(preferences?.popoverShortcut),
  };
}
