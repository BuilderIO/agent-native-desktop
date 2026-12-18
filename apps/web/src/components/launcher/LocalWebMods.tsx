import { useNativeExternalCards } from "./useNativeExternalCards";
import { nativeExternalListing, nativeExternalStatus } from "./nativeExternalClient";
import { isLocalWebId } from "@t3tools/shared/localWebApps";
import { useGT, useMessages } from "gt-react";
import { hasLocalWebListings, localWebModListings } from "./developerToolsCatalog";
import { useEffect, useState } from "react";
import { editors, useLibrary } from "./library";
import { localWebMods, type LocalWebModState } from "./localWebClient";
import { NativeMods, type NativeMod } from "./NativeMods";
import { changeHostMod, hostModActions, useHostMods } from "./hostMods";
import { ModReopenNotice } from "./ModReopenNotice";
import { removeNativeMod } from "./removalRecovery";
import { hasSource } from "./sourceClient";

/** Apps whose mods the host keeps as on/off choices: local web apps, developer tools and Plannotator. */
export function hasLocalWebMods(id: string) {
  return isLocalWebId(id) || hasLocalWebListings(id);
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
    window.addEventListener("native-mods-changed", refresh);
    window.addEventListener("focus", refresh);
    void installedHostMods(apps.split("\n")).then(
      (next) => live && setRead({ key: apps, ...next }),
    );
    return () => {
      live = false;
      window.removeEventListener("native-mods-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [request]);

  // A refused change re-reads too, so the list shows what the host kept.
  async function remove(appId: string, modId: string) {
    // Native changes already notify the Installed list through native-mods-changed.
    return removeNativeMod(appId, modId, () => changeHostMod(appId, modId, false)).finally(() => {
      if (!nativeExternalListing(appId)) setVersion((value) => value + 1);
    });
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
    "modern-workbench": [
      gt("Modern Workbench"),
      gt("Move the toolbar above the sidebar and press Cmd+K on selected code to ask an agent."),
    ],
    "vertical-tabs": [
      gt("Vertical Tabs"),
      gt("Search open files by editor group in a sidebar you can toggle with Option+Shift+V."),
    ],
    "library-shortcuts": [
      gt("Library shortcuts"),
      gt("Press Alt + Shift + 1, 2 or 3 to open Photos, Albums or Favorites."),
    ],
    "selection-focus": [
      gt("Selection focus"),
      gt("Dim unselected thumbnails while you choose photos."),
    ],
    "thumbnail-privacy": [
      gt("Blur thumbnails"),
      gt("Blur photos until you point at a thumbnail or focus it with the keyboard."),
    ],
    "route-comments": [
      gt("Route comments"),
      gt(
        "Turn a // @Claude or // @ChatGPT review note into a targeted edit you can inspect before applying.",
      ),
    ],
    "ask-selection": [
      gt("Ask about selected code"),
      gt("Copy selected code and its file name for chat from the context menu or Command Palette."),
    ],
    "compare-answers": [
      gt("Compare answers"),
      gt("See which words or lines changed between two replies to the same prompt."),
    ],
    "collect-code": [
      gt("Collect code"),
      gt("Download every code block in a reply as one Markdown file, in order."),
    ],
    "prompt-preflight": [
      gt("Check before sending"),
      gt("Spot a risky action in your prompt before it runs."),
    ],
    "session-brief-export": [
      gt("Copy a handoff"),
      gt("Take a clean summary of this session into another workspace."),
    ],
    custom: [gt("Your changes"), gt("The changes you asked an assistant to make.")],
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
