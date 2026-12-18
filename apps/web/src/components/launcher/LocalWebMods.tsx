import { useGT, useMessages } from "gt-react";
import { localWebModListings } from "./developerToolsCatalog";
import { useEffect, useState } from "react";
import { closeEditor, editors, useLibrary } from "./library";
import { localWebMods, setLocalWebMod, type LocalWebModState } from "./localWebClient";
import { NativeMods, type NativeMod } from "./NativeMods";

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
    setState(await setLocalWebMod(appId, modId, enabled));
    closeEditor(appId);
  }

  return { state, error, set };
}

export function LocalWebDetailMods({ appId }: { readonly appId: string }) {
  const gt = useGT();
  const m = useMessages();
  const { library } = useLibrary();
  const installed = !!library.installed[appId];
  const appName = editors.find((entry) => entry.id === appId)?.name ?? appId;
  const { state, error, set } = useLocalWebMods(appId);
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
    requiresApp: installed || appId === "immich" ? undefined : appName,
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
