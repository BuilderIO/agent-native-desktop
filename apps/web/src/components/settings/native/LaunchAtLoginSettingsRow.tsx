import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { localEnvironmentIdAtom } from "../../../state/primaryEnvironment";
import { Switch } from "../../ui/switch";
import { SettingsRow } from "../settingsLayout";
import { useSettingsScope } from "../SettingsScopeContext";
import { useSearchableSetting } from "../settingsSearch";

/** Belongs to this Mac, so it hides while Settings shows another machine. */
export function LaunchAtLoginSettingsRow() {
  const gt = useGT();
  const setting = useSearchableSetting()("launch-at-login");
  const { scope } = useSettingsScope();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const isRemote = scope.kind === "environment" && scope.environmentId !== localEnvironmentId;
  const bridge = window.desktopBridge;
  const native = bridge?.getClientPlatform?.() === "darwin" ? bridge.native : undefined;
  // Older desktop shells lack one or both methods.
  const api =
    !isRemote && native && "getLaunchAtLogin" in native && "setLaunchAtLogin" in native
      ? native
      : undefined;
  const [enabled, setEnabled] = useState<boolean | null>();
  const [pending, setPending] = useState(false);
  /** The state macOS did not accept, until a later read shows it. */
  const [refused, setRefused] = useState<boolean | null>(null);
  const changing = useRef(false);
  const generation = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- macOS can change this setting while the app is open.
  useEffect(() => {
    if (!api || pending) return;
    const refresh = () => {
      if (changing.current) return;
      const request = ++generation.current;
      void api
        .getLaunchAtLogin()
        .catch(() => null)
        .then((value) => {
          if (request !== generation.current) return;
          setEnabled(value);
          setRefused((current) => (current === value ? null : current));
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

  if (!api || enabled === undefined) return null;
  const change = (next: boolean) => {
    // State lags a second click in the same frame; the ref does not.
    if (changing.current) return;
    changing.current = true;
    generation.current++;
    setPending(true);
    setRefused(null);
    void api
      .setLaunchAtLogin(next)
      .then(
        (actual) => {
          setEnabled(actual);
          setRefused(actual === next ? null : next);
        },
        () => setRefused(next),
      )
      .then(() => {
        changing.current = false;
        setPending(false);
      });
  };

  const warning = refused === null ? null : gt`Could not change launch at login. Try again.`;
  return (
    <SettingsRow
      {...setting}
      devicePreference
      description={warning ? <span role="alert">{warning}</span> : null}
      control={
        enabled === null ? (
          <span role="status">{gt`Unavailable`}</span>
        ) : (
          <Switch
            aria-label={setting.title}
            checked={enabled}
            disabled={pending}
            onCheckedChange={(checked) => change(Boolean(checked))}
          />
        )
      }
    />
  );
}
