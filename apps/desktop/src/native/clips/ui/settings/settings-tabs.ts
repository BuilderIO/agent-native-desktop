import type { SettingsTab } from "./settings.tsx";

// Source app.tsx:7772-7783 `settingsTabIsAvailable`: every tab the settings window may sit on.
// It omits "labs", so the source's effect resets a Labs selection to General; the port derives
// the same result during render. Making Labs live would be an intentional deviation (feature
// flag), not faithful mode.
export type SettingsTabAvailability = {
  meetingsEnabled: boolean;
  dictationEnabled: boolean;
};

export function settingsTabAvailable(
  tab: SettingsTab,
  { meetingsEnabled, dictationEnabled }: SettingsTabAvailability,
): boolean {
  return (
    tab === "general" ||
    tab === "recording" ||
    tab === "rewind" ||
    tab === "advanced" ||
    (tab === "meetings" && meetingsEnabled) ||
    (tab === "dictation" && dictationEnabled)
  );
}
