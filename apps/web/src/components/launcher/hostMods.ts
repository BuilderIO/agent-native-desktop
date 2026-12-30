import { runtimeMods, runtimeModEnabled } from "./runtimeMods";
import { msg, useGT } from "gt-react";
import { useEffect, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { m } from "~/i18n/messages";
import {
  acquireForMod,
  editors,
  isAppInstalled,
  useLibrary,
  appModFlags,
  toggleMod,
  noteModChanges,
  settleTabMods,
} from "./library";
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

export function subscribeHostMods(receive: (id: string, next: Status) => void) {
  listeners.add(receive);
  return () => {
    listeners.delete(receive);
  };
}

// An install can outlive its sheet. A reopened card observes the write, even if
// its initial read started while the parent was still downloading.
export function useHostMods(appId: string, readSaved: boolean | "preparing" = true) {
  const gt = useGT();
  const installed = !!useLibrary().library.installed[appId];
  const [read, setRead] = useState<{
    appId: string;
    installed: boolean;
    status: Status | null;
    error: string;
  }>();
  // Keep the preparing cards mounted through installation. A removed parent
  // invalidates its saved choices immediately, even before the next read.
  const current =
    readSaved && read?.appId === appId && (!read.installed || installed) ? read : null;
  const setStatus = (status: Status) => setRead({ appId, installed, status, error: "" });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The desktop host owns the saved choices.
  useEffect(() => {
    if (!readSaved) return;
    let revision = 0;
    const receive = (id: string, next: Status) => {
      if (id !== appId) return;
      revision++;
      setRead({ appId, installed, status: next, error: "" });
    };
    const unsubscribe = subscribeHostMods(receive);
    const refresh = () => {
      const request = ++revision;
      const app = { id: appId };
      const pending = isExternalNativeApp(app)
        ? nativeExternalStatus(app.id)
        : localWebMods(appId).then((mods) => ({ mods }));
      void pending.then(
        (next) => request === revision && receive(appId, next),
        () =>
          request === revision &&
          setRead({
            appId,
            installed,
            status: null,
            error: gt`Could not read the mods for this app.`,
          }),
      );
    };
    refresh();
    // Handy checks Accessibility in its own window. Recheck when the user returns.
    if (appId === "handy" && installed) window.addEventListener("focus", refresh);
    return () => {
      revision++;
      window.removeEventListener("focus", refresh);
      unsubscribe();
    };
  }, [appId, gt, readSaved, installed]);
  return { status: current?.status ?? null, setStatus, error: current?.error ?? "" };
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
): Promise<"cancelled" | "changed" | "reload"> {
  const app = editors.find((entry) => entry.id === appId);
  if (!app) throw new Error(m(msg("Something went wrong. Try again.")));
  if (enabled) {
    const consent = appId === "ghostty" && ghosttyConsent(modId);
    if (signal.aborted || (consent && !(await requestConfirmDialog(consent)))) return "cancelled";
    const ready = await acquireForMod(app, signal, { authorized: true });
    if (signal.aborted) return "cancelled";
    if (!ready || !isAppInstalled(appId))
      throw new Error(m(msg`Could not install ${{ name: app.name }}. Try again.`));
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
  // Keep a separate pending change per saved host preference. An inverse toggle
  // can match the running edition again without reopening or closing the app.
  const saved = next.mods.find((mod) => mod.id === modId);
  const reload = saved && "reopenRequired" in saved && saved.reopenRequired;
  const key = "host:" + modId;
  if (reload) noteModChanges([{ appId, id: key, update: true }]);
  else if (saved && "active" in saved) settleTabMods(appId, new Set([key]));
  for (const receive of listeners) receive(appId, next);
  return reload ? "reload" : "changed";
}

export function hostModActions(appId: string, modId: string) {
  return {
    abortable: true,
    get: async (signal: AbortSignal, saving: () => void) => {
      const outcome = await changeHostMod(appId, modId, true, signal, saving);
      if (outcome !== "changed") return outcome;
    },
    remove: () => removeNativeMod(appId, modId, () => changeHostMod(appId, modId, false)),
  };
}

export async function changeRuntimeMod(
  appId: string,
  modId: string,
  enabled: boolean,
  signal = new AbortController().signal,
  saving?: () => void,
) {
  const mod = Object.values(runtimeMods).find((item) => item.id === modId && item.supports(appId));
  const app = editors.find((item) => item.id === appId);
  if (!app || !mod || signal.aborted) return false;
  if (
    enabled &&
    !isAppInstalled(appId) &&
    !(await acquireForMod(app, signal, { authorized: true }))
  )
    return false;
  if (signal.aborted || !isAppInstalled(appId)) return false;
  saving?.();
  toggleMod(appId, mod.id, enabled !== mod.inverted);
  return runtimeModEnabled(mod, appModFlags(appId)) === enabled;
}

export function runtimeModActions(appId: string, modId: string) {
  return {
    abortable: true,
    get: async (signal: AbortSignal) => {
      const install = () => changeRuntimeMod(appId, modId, true, signal);
      const ok =
        modId === runtimeMods.photoFill.id
          ? await (await import("./imageEdit")).addPhotoFill(signal, install)
          : await install();
      if (!ok) return "cancelled" as const;
    },
    remove: async () => {
      await changeRuntimeMod(appId, modId, false);
    },
  };
}
