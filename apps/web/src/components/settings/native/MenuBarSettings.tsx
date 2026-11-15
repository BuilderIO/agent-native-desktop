import { useEffect, useState } from "react";
import { Switch } from "../../ui/switch";
import { SettingsRow, SettingsSection } from "../settingsLayout";

type Preferences = { meetings: boolean; clips: boolean; calendar: boolean };
export function MenuBarSettings() {
  const api = window.desktopBridge?.native;
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads persisted preferences from the desktop tray owner on mount.
  useEffect(() => {
    let active = true;
    if (api?.menuBarPreferences) {
      void api
        .menuBarPreferences()
        .then((value) => {
          if (active) setPreferences(value);
        })
        .catch(() => {
          if (active) setError("Could not load menu bar settings. Reopen Settings to retry.");
        })
        .finally(() => {
          if (active) setLoaded(true);
        });
    }
    return () => {
      active = false;
    };
  }, [api]);
  return (
    <SettingsSection title="Menu bar" id="menu-bar">
      {!preferences && (
        <SettingsRow
          title={
            api?.menuBarPreferences
              ? loaded
                ? "Menu bar settings are available on macOS."
                : "Loading menu bar settings…"
              : "Available in the desktop app"
          }
        />
      )}
      {preferences &&
        (
          [
            ["meetings", "Meeting Notes", "Show upcoming meetings and start notes."],
            ["clips", "Clips", "Open the recording flow from the menu bar."],
            [
              "calendar",
              "Calendar",
              "Show the next event countdown. Off by default to avoid duplicate meeting previews.",
            ],
          ] as const
        ).map(([key, title, description]) => (
          <SettingsRow
            key={key}
            title={title}
            description={description}
            control={
              <Switch
                aria-label={`${title} menu bar item`}
                checked={preferences[key]}
                disabled={pending}
                onCheckedChange={(checked) => {
                  if (!api || pending) return;
                  setPending(true);
                  setError(null);
                  void api
                    .updateMenuBarPreferences({ ...preferences, [key]: checked })
                    .then((value) => {
                      if (!value) throw new Error("Menu bar unavailable");
                      setPreferences(value);
                    })
                    .catch(() => setError("Could not save menu bar settings. Try again."))
                    .finally(() => setPending(false));
                }}
              />
            }
          />
        ))}
      {error && <SettingsRow title={error} role="alert" />}
    </SettingsSection>
  );
}
