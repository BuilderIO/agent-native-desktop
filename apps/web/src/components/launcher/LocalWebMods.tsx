import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { hasEditorRecommendations } from "./runtimeMods";
import { useNativeExternalCards } from "./useNativeExternalCards";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import {
  isExternalNativeApp,
  nativeExternalListing,
  nativeExternalStatus,
} from "./nativeExternalClient";
import { isLocalWebId } from "@t3tools/shared/localWebApps";
import { useGT, useMessages } from "gt-react";
import { hasLocalWebListings, localWebModListings } from "./developerToolsCatalog";
import { useEffect, useState } from "react";
import { editors, isLocalApp, useLibrary } from "./library";
import { localWebMods, type LocalWebModState } from "./localWebClient";
import { NativeMods, type NativeMod } from "./NativeMods";
import { hostModActions, subscribeHostMods, useHostMods } from "./hostMods";
import { ModReopenNotice } from "./ModReopenNotice";
import { hasSource } from "./sourceClient";

/** Apps whose mods the host keeps as on/off choices: local web apps, developer tools and Plannotator. */
export function hasLocalWebMods(id: string) {
  return isLocalWebId(id) || hasLocalWebListings(id);
}

export function hasSetupMods(app: ArtcraftApp) {
  return (
    isExternalNativeApp(app) ||
    app.id === "appflowy" ||
    app.id === "dbeaver" ||
    isSourceEditableEditor(app.id) ||
    hasLocalWebMods(app.id)
  );
}

export function canOpenTabMods({ app, photo, url }: ReturnType<typeof useLibrary>["tabs"][number]) {
  if (photo || isLocalApp(app)) return false;
  return (
    app.id === "t3" ||
    (hasSource && (isSourceEditableEditor(app.id) || hasLocalWebMods(app.id))) ||
    (!!app.web &&
      (hasSource || hasEditorRecommendations(app.id)) &&
      url === window.location.protocol + "//" + app.id + ".artcraft.invalid/")
  );
}

export type InstalledLocalWebMod = LocalWebModState & { readonly appId: string };

/** The enabled mods of these apps, read from the host that runs them. */
async function installedHostMods(appIds: readonly string[]) {
  const reads = await Promise.allSettled(
    appIds.map(async (appId) => {
      const native = nativeExternalListing(appId);
      const mods = native
        ? (await nativeExternalStatus(native.id)).mods.map((mod) => ({
            ...mod,
            description: mod.summary,
          }))
        : await localWebMods(appId);
      return mods
        .filter((mod) => mod.enabled)
        .map((mod): InstalledLocalWebMod => ({ ...mod, appId }));
    }),
  );
  return {
    mods: reads.flatMap((read) => (read.status === "fulfilled" ? read.value : [])),
    failed: reads.some((read) => read.status === "rejected"),
  };
}

export function useInstalledHostMods(appIds: readonly string[]) {
  const key = appIds
    .filter((id) => hasLocalWebMods(id) || nativeExternalListing(id)?.mods.length)
    .toSorted()
    .join("\n");
  const [read, setRead] = useState<{
    readonly key: string;
    readonly mods: readonly InstalledLocalWebMod[];
    readonly failed: boolean;
  } | null>(null);
  const [version, setVersion] = useState(0);

  // A removal bumps the version to read again; the last list stays on screen meanwhile.
  const request = `${version}\n${key}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the installed apps' saved mod choices from the desktop host.
  useEffect(() => {
    const apps = request.slice(request.indexOf("\n") + 1);
    if (!hasSource || !apps) return;
    let live = true;
    const refresh = () => setVersion((value) => value + 1);
    const ids = apps.split("\n");
    const unsubscribe = subscribeHostMods((appId) => {
      if (ids.includes(appId)) refresh();
    });
    window.addEventListener("focus", refresh);
    void installedHostMods(ids).then((next) => live && setRead({ key: apps, ...next }));
    return () => {
      live = false;
      unsubscribe();
      window.removeEventListener("focus", refresh);
    };
  }, [request]);

  async function remove(appId: string, modId: string) {
    try {
      await hostModActions(appId, modId).remove();
    } catch (cause) {
      setVersion((value) => value + 1);
      throw cause;
    }
  }

  const current = !key ? { mods: [], failed: false } : read?.key === key ? read : null;
  return {
    mods: current?.mods ?? [],
    loading: hasSource && !current,
    failed: current?.failed ?? false,
    retry: () => setVersion((value) => value + 1),
    remove,
  };
}

export function useHostModCards(appId: string, enabled: boolean) {
  const gt = useGT();
  const m = useMessages();
  const { library } = useLibrary();
  const installed = !!library.installed[appId];
  // Keep the same cards mounted but read the host again when the install receipt arrives.
  const { status, setStatus, error } = useHostMods(appId, enabled && (installed || "preparing"));
  const nativeStatus =
    enabled && status && "installed" in status && status.id === appId ? status : null;
  const native = useNativeExternalCards(appId, nativeStatus);
  if (!enabled) return { mods: [], error: "", loading: false, reopenRequired: false };
  if (nativeExternalListing(appId))
    return {
      mods: native,
      nativeStatus,
      setStatus,
      error,
      loading: !status && !error,
      reopenRequired: false,
    };
  const requiresApp = installed ? undefined : editors.find((app) => app.id === appId)?.name;
  // Copy for the starter mods is translated here. Anything else shows the host's own text.
  const copy: Record<string, readonly [string, string]> = {
    "library-shortcuts": [
      gt`Library shortcuts`,
      gt`Press Alt + Shift + 1, 2 or 3 to open Photos, Albums or Favorites.`,
    ],
    "selection-focus": [
      gt`Selection focus`,
      gt`Dim unselected thumbnails while you choose photos.`,
    ],
    "thumbnail-privacy": [
      gt`Blur thumbnails`,
      gt`Blur photos until you point at a thumbnail or focus it with the keyboard.`,
    ],
    custom: [gt`Your changes`, gt`The changes you asked an assistant to make.`],
  };
  for (const listing of localWebModListings) {
    if (listing.appId === appId) copy[listing.id] = [m(listing.name), m(listing.summary)];
  }
  const mods: NativeMod[] = (status?.mods ?? []).map((mod) => ({
    id: mod.id,
    name: copy[mod.id]?.[0] ?? mod.name,
    summary: copy[mod.id]?.[1] ?? ("description" in mod ? mod.description : mod.summary),
    installed: mod.enabled,
    requiresApp,
    ...hostModActions(appId, mod.id),
  }));
  return {
    mods,
    error,
    loading: !status && !error,
    reopenRequired: status?.mods.some((mod) => "reopenRequired" in mod && mod.reopenRequired),
  };
}

export function LocalWebDetailMods({ appId }: { readonly appId: string }) {
  const { mods, error, reopenRequired } = useHostModCards(appId, true);
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {reopenRequired && <ModReopenNotice appId={appId} />}
      <NativeMods appId={appId} mods={mods} />
    </>
  );
}
