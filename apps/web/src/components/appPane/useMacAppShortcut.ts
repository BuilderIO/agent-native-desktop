import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { formatLauncherError } from "../launcher/launcherError";
import { macAppIcon } from "../launcher/macAppIcon";
import { hasT3Shortcut, source } from "../launcher/sourceClient";
import { toastManager } from "../ui/toast";

export type MacAppSpec = {
  readonly name: string;
  /** A web URL, or `editorShortcutHref(id)` for a Store app that opens locally. */
  readonly url: string;
  /** Image URL of the app's artwork. Anything the shortcut cannot embed gets a lettered tile. */
  readonly artwork?: string | undefined;
};

/** Install state and the one-click toggle for an app's own Mac app (a Dock and Spotlight shortcut). */
export function useMacAppShortcut(spec: MacAppSpec | null) {
  const gt = useGT();
  const [installed, setInstalled] = useState<boolean | null>();
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  if (!spec || !hasT3Shortcut) return null;
  const macApp = { name: spec.name, url: spec.url };

  function refresh(open: boolean) {
    const id = ++request.current;
    setInstalled(undefined);
    setBusy(false);
    if (!open) return;
    void source({ action: "macAppStatus", macApp })
      .then((reply) => reply.macApp)
      .catch(() => undefined)
      .then((status) => {
        if (id === request.current)
          setInstalled(
            status?.supported && typeof status.installed === "boolean" ? status.installed : null,
          );
      });
  }

  function toggle() {
    if (busy || installed == null) return;
    const id = ++request.current;
    const install = !installed;
    setBusy(true);
    void (install ? macAppIcon(spec?.artwork) : Promise.resolve(undefined))
      .then((icon) =>
        source({
          action: install ? "macAppInstall" : "macAppRemove",
          macApp: icon ? { ...macApp, icon } : macApp,
        }),
      )
      .then((reply) => {
        const status = reply.macApp;
        if (!status?.supported || status.installed !== install) throw new Error();
        if (id === request.current) setInstalled(status.installed);
        if (install)
          toastManager.add({ type: "success", title: gt("Shortcut added to Applications") });
      })
      .catch((cause) => {
        toastManager.add({
          type: "error",
          title: install
            ? gt("Could not add the Mac shortcut")
            : gt("Could not remove the Mac shortcut"),
          description: formatLauncherError(cause, ""),
        });
      })
      .finally(() => {
        if (id === request.current) setBusy(false);
      });
  }

  return { installed, disabled: busy || installed == null, refresh, toggle };
}
