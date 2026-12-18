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
    "journal-shortcut": [
      gt("Journal shortcut"),
      gt("Press Option J in a note to add today's journal tag."),
    ],
    "sync-summary": [
      gt("Sync summary"),
      gt("Show how many folders are up to date, working or need attention."),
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
      gt("Sync help"),
      gt(
        "Add a button that copies a short sync status for an assistant, without folder names, paths or device IDs.",
      ),
    ],
    "larger-text": [gt("Larger text"), gt("Scale notes, menus and spacing up about 12 percent.")],
    "ask-selection": [
      gt("Ask @Agent about selection"),
      gt(
        "Add a status-bar button and Option+Shift+A shortcut to copy the active file and selection for a local Agent-Native assistant.",
      ),
    ],
    "focus-workbench": [
      gt("Compact Focus Mode"),
      gt(
        "Press Option+Shift+Z to dim sidebar and status chrome inside the embedded IDE tab. Turning it off restores stock Code OSS.",
      ),
    ],
    "prompt-preflight": [
      gt("Prompt Preflight & Action Guard"),
      gt(
        "Show live token estimates, flag high-impact actions before sending, and insert plan-first or read-only prompt scaffolds (Option+Shift+P).",
      ),
    ],
    "session-brief-export": [
      gt("Redacted Session Brief"),
      gt(
        "Copy visible turns as a secret-redacted Markdown brief for handing off to another Agent Native workspace (Option+Shift+E).",
      ),
    ],
    "prompt-starters": [
      gt("Prompt starters"),
      gt("Buttons above the message box that start a summary, rewrite or plan."),
    ],
    "answer-style": [
      gt("Answer style"),
      gt("Buttons under the message box that ask for a shorter or step-by-step answer."),
    ],
    "image-starter": [
      gt("Image starter"),
      gt("Press Option G to add a ready-to-run image graph that needs no model."),
    ],
    "run-time": [gt("Run time"), gt("Show how long your last run took.")],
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
