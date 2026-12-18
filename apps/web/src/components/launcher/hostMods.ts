import { msg, useGT } from "gt-react";
import { useEffect, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { m } from "~/i18n/messages";
import { acquireForMod, closeEditor, editors, isAppInstalled } from "./library";
import { localWebMods, setLocalWebMod, type LocalWebModState } from "./localWebClient";
import {
  isExternalNativeApp,
  nativeExternalSetMod,
  nativeExternalStatus,
  type NativeExternalAppStatus,
} from "./nativeExternalClient";

import { removeNativeMod } from "./removalRecovery";

type Status = NativeExternalAppStatus | { mods: readonly LocalWebModState[] };
const listeners = new Set<(id: string, next: Status) => void>();

// An install can outlive its sheet. A reopened card observes the write, even if
// its initial read started while the parent was still downloading.
export function useHostMods(appId: string, readSaved = true) {
  const gt = useGT();
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The desktop host owns the saved choices.
  useEffect(() => {
    let live = true;
    const receive = (id: string, next: Status) => {
      if (id !== appId) return;
      live = false;
      setStatus(next);
      setError("");
    };
    listeners.add(receive);
    if (readSaved) {
      const app = { id: appId };
      const read = isExternalNativeApp(app)
        ? nativeExternalStatus(app.id)
        : localWebMods(appId).then((mods) => ({ mods }));
      void read.then(
        (next) => live && receive(appId, next),
        () => live && setError(gt("Could not read the mods for this app.")),
      );
    }
    return () => {
      live = false;
      listeners.delete(receive);
    };
  }, [appId, gt, readSaved]);
  return { status, setStatus, error };
}

function ghosttyConsent(id: string) {
  switch (id) {
    case "toggle-tabs":
      return m(
        msg(
          "Allow Agent Native to use macOS Accessibility to recognize ⌘B and switch tabs in your isolated Ghostty window? It never reads terminal contents.",
        ),
      );
    case "natural-language-terminal":
      return m(
        msg(
          "Allow Agent Native to use macOS Accessibility to recognize ⌘I and paste suggested commands into your isolated Ghostty window? Commands never auto-run.",
        ),
      );
    case "fix-this-error":
      return m(
        msg(
          "Allow Agent Native to use macOS Accessibility to recognize ⇧⌘I, read your selected error, and paste fix commands into your isolated Ghostty window? Commands never auto-run.",
        ),
      );
  }
}

/** One verified change for the app page, Store and chat. Removal never installs an app. */
export async function changeHostMod(
  appId: string,
  modId: string,
  enabled: boolean,
  signal = new AbortController().signal,
  saving?: () => void,
): Promise<"cancelled" | "changed"> {
  const app = editors.find((entry) => entry.id === appId);
  if (!app) throw new Error(m(msg("Something went wrong. Try again.")));
  if (enabled) {
    const consent = appId === "ghostty" && ghosttyConsent(modId);
    if (signal.aborted || (consent && !(await requestConfirmDialog(consent)))) return "cancelled";
    const ready = await acquireForMod(app, signal);
    if (signal.aborted) return "cancelled";
    if (!ready || !isAppInstalled(appId))
      throw new Error(m(msg("Could not install {name}. Try again."), { name: app.name }));
  }
  // The preference write cannot be cancelled once sent to the host.
  saving?.();
  const next = isExternalNativeApp(app)
    ? await nativeExternalSetMod(app.id, modId, enabled)
    : { mods: await setLocalWebMod(appId, modId, enabled) };
  if (
    ("installed" in next && (next.id !== appId || (enabled && !next.installed))) ||
    !next.mods.some((mod) => mod.id === modId && mod.enabled === enabled)
  )
    throw new Error(m(msg("Something went wrong. Try again.")));
  // drawDB updates its menus in place, including when autosave is off.
  if (enabled && !("installed" in next) && appId !== "drawdb") closeEditor(appId);
  for (const receive of listeners) receive(appId, next);
  return "changed";
}

export function hostModActions(appId: string, modId: string) {
  return {
    abortable: true,
    get: async (signal: AbortSignal, saving: () => void) => {
      await changeHostMod(appId, modId, true, signal, saving);
    },
    remove: () => removeNativeMod(appId, modId, () => changeHostMod(appId, modId, false)),
  };
}
