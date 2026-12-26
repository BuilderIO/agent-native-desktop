import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { Switch } from "../../ui/switch";
import { SettingsRow } from "../settingsLayout";

export function LaunchAtLoginSettingsRow() {
  const gt = useGT();
  const bridge = window.desktopBridge;
  const api = bridge?.getClientPlatform?.() === "darwin" ? bridge.native : undefined;
  const [enabled, setEnabled] = useState<boolean | null>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- macOS can change this setting while the app is open.
  useEffect(() => {
    if (!api?.getLaunchAtLogin || pending) return;
    const refresh = () => {
      const request = ++generation.current;
      void api
        .getLaunchAtLogin()
        .catch(() => null)
        .then((value) => {
          if (request === generation.current) setEnabled(value);
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 5000);
    return () => {
      generation.current++;
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, [api, pending]);

  if (!api?.getLaunchAtLogin || enabled === undefined) return null;
  const change = (next: boolean) => {
    if (pending) return;
    generation.current++;
    setPending(true);
    setFailed(false);
    void api
      .setLaunchAtLogin(next)
      .then(
        (actual) => {
          setEnabled(actual);
          setFailed(actual !== next);
        },
        () => setFailed(true),
      )
      .then(() => setPending(false));
  };

  const title = gt`Launch at login`;
  const warning = failed ? gt`Could not change launch at login. Try again.` : null;
  return (
    <SettingsRow
      devicePreference
      title={title}
      description={warning ? <span role="alert">{warning}</span> : null}
      control={
        enabled === null ? (
          <span role="status">{gt`Unavailable`}</span>
        ) : (
          <Switch
            aria-label={title}
            checked={enabled}
            disabled={pending}
            onCheckedChange={(checked) => change(Boolean(checked))}
          />
        )
      }
    />
  );
}
