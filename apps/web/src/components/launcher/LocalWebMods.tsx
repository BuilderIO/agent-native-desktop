import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { closeEditor, useLibrary } from "./library";
import { localWebMods, setLocalWebMod, type LocalWebModState } from "./localWebClient";
import { NativeMods, type NativeMod } from "./NativeMods";

// Mods of a local web app turn on at its next open. A copy that is open closes so the change shows.
export function LocalWebDetailMods({ appId }: { readonly appId: string }) {
  const gt = useGT();
  const { library } = useLibrary();
  const [state, setState] = useState<readonly LocalWebModState[] | null>(null);
  const [error, setError] = useState("");
  const installed = !!library.installed[appId];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the app's saved mod choices from the desktop host on mount.
  useEffect(() => {
    let live = true;
    void localWebMods(appId).then(
      (next) => live && setState(next),
      () => live && setError(gt("Could not read the mods for this app.")),
    );
    return () => {
      live = false;
    };
  }, [appId, gt]);

  async function set(modId: string, enabled: boolean) {
    setState(await setLocalWebMod(appId, modId, enabled));
    closeEditor(appId);
  }

  // Copy for the starter mods is translated here. Anything else shows the host's own text.
  const copy: Record<string, readonly [string, string]> = {
    "modern-workbench": [
      gt("Modern Workbench"),
      gt("Give code more room with a compact toolbar above the sidebar and softer tabs."),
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
    "sync-help": [
      gt("Copy a sync report"),
      gt(
        "Open Help to check exactly what you’ll copy. Folder names, paths and device IDs stay private.",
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
    "responsive-bar": [
      gt("Responsive Viewport Bar"),
      gt(
        "Switch the inspected page between 390px mobile, 768px tablet and full width in one click.",
      ),
    ],
    "quick-ports": [
      gt("Quick Dev Server Presets"),
      gt(
        "Fill common localhost ports (Vite, Next.js, Astro, Storybook) in one click without scanning.",
      ),
    ],
    "story-jump": [
      gt("Quick Story Jump"),
      gt("Jump straight to any story from your local Storybook index directly from the top bar."),
    ],
    "viewport-bar": [
      gt("Responsive Viewport Bar"),
      gt(
        "Preview stories at 390px mobile, 768px tablet or full width right from the Storybook toolbar.",
      ),
    ],
    custom: [gt("Your changes"), gt("The changes you asked an assistant to make.")],
  };
  const mods: NativeMod[] = (state ?? []).map((mod) => ({
    id: mod.id,
    name: copy[mod.id]?.[0] ?? mod.name,
    summary: copy[mod.id]?.[1] ?? mod.description,
    installed: mod.enabled,
    requiresApp: installed || appId === "immich" ? undefined : appId,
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
