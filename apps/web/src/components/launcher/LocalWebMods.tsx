import {
  nativeExternalListing,
  nativeExternalStatus,
  nativeExternalSetMod,
} from "./nativeExternalClient";
import { isLocalWebId } from "@t3tools/shared/localWebApps";
import { useGT, useMessages } from "gt-react";
import { hasLocalWebListings, localWebModListings } from "./developerToolsCatalog";
import { useEffect, useState } from "react";
import { closeEditor, editors, useLibrary } from "./library";
import { localWebMods, setLocalWebMod, type LocalWebModState } from "./localWebClient";
import { NativeMods, type NativeMod } from "./NativeMods";
import { hasSource } from "./sourceClient";

/** Apps whose mods the host keeps as on/off choices: local web apps, developer tools and Plannotator. */
export function hasLocalWebMods(id: string) {
  return isLocalWebId(id) || hasLocalWebListings(id);
}

/** Turns one mod on or off for the Store, Installed and agent tools alike. */
export async function changeLocalWebMod(appId: string, modId: string, enabled: boolean) {
  const next = await setLocalWebMod(appId, modId, enabled);
  closeEditor(appId);
  return next;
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
    const native = nativeExternalListing(appId);
    if (native) return nativeExternalSetMod(native.id, modId, false);
    await changeLocalWebMod(appId, modId, false).catch(() => undefined);
    setVersion((value) => value + 1);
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

// Mods of a local web app turn on at its next open. A copy that is open closes so the change shows.
export function useLocalWebMods(appId: string, readSaved = true) {
  const gt = useGT();
  const [state, setState] = useState<readonly LocalWebModState[] | null>(null);
  const [error, setError] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the app's saved mod choices from the desktop host on mount.
  useEffect(() => {
    if (!readSaved) return;
    let live = true;
    void localWebMods(appId).then(
      (next) => live && setState(next),
      () => live && setError(gt("Could not read the mods for this app.")),
    );
    return () => {
      live = false;
    };
  }, [appId, gt, readSaved]);

  async function set(modId: string, enabled: boolean) {
    setState(await changeLocalWebMod(appId, modId, enabled));
  }

  return { state, error, set };
}

export function LocalWebDetailMods({ appId }: { readonly appId: string }) {
  const gt = useGT();
  const m = useMessages();
  const { library } = useLibrary();
  const installed = !!library.installed[appId];
  const { state, error, set } = useLocalWebMods(appId);
  const requiresApp =
    installed || appId === "immich" ? undefined : editors.find((app) => app.id === appId)?.name;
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
  const mods: NativeMod[] = (state ?? []).map((mod) => ({
    id: mod.id,
    name: copy[mod.id]?.[0] ?? mod.name,
    summary: copy[mod.id]?.[1] ?? mod.description,
    installed: mod.enabled,
    requiresApp,
    get: () => set(mod.id, true),
    remove: () => set(mod.id, false),
  }));
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <NativeMods appId={appId} mods={mods} />
    </>
  );
}
