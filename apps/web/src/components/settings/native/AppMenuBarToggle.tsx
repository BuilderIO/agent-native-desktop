import { msg, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { m } from "../../../i18n/messages";
import { Switch } from "../../ui/switch";
import { SettingsRow } from "../settingsLayout";

type Preferences = { meetings: boolean; clips: boolean; calendar: boolean };
export type MenuBarAppKey = keyof Preferences;

// Same strings the shell's "Menu bar" section used, now shown inside each app's own settings.
const LABELS: Record<MenuBarAppKey, { readonly title: string; readonly description: string }> = {
  meetings: {
    title: msg("Meeting Notes"),
    description: msg("Show upcoming meetings and start notes."),
  },
  clips: { title: msg("Clips"), description: msg("Open the recording flow from the menu bar.") },
  calendar: {
    title: msg("Calendar"),
    description: msg(
      "Show the next event countdown. Off by default to avoid duplicate meeting previews.",
    ),
  },
};

/** The menu-bar item toggle for one app, rendered with that app's settings (per-app placement). */
export function AppMenuBarToggle({ appKey }: { appKey: MenuBarAppKey }) {
  const gt = useGT();
  const resolve = useMessages();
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
          if (active)
            setError(m(msg("Could not load menu bar settings. Reopen Settings to retry.")));
        })
        .finally(() => {
          if (active) setLoaded(true);
        });
    }
    return () => {
      active = false;
    };
  }, [api]);
  const label = LABELS[appKey];
  if (!preferences) {
    return (
      <SettingsRow
        title={
          api?.menuBarPreferences
            ? loaded
              ? gt("Menu bar settings are available on macOS.")
              : gt("Loading menu bar settings…")
            : gt("Available in the desktop app")
        }
      />
    );
  }
  return (
    <>
      <SettingsRow
        title={resolve(label.title)}
        description={resolve(label.description)}
        control={
          <Switch
            aria-label={gt("{title} menu bar item", { title: resolve(label.title) })}
            checked={preferences[appKey]}
            disabled={pending}
            onCheckedChange={(checked) => {
              if (!api || pending) return;
              setPending(true);
              setError(null);
              void api
                .updateMenuBarPreferences({ ...preferences, [appKey]: checked })
                .then((value) => {
                  if (!value) throw new Error("Menu bar unavailable");
                  setPreferences(value);
                })
                .catch(() => setError(gt("Could not save menu bar settings. Try again.")))
                .finally(() => setPending(false));
            }}
          />
        }
      />
      {error && <SettingsRow title={error} role="alert" />}
    </>
  );
}
