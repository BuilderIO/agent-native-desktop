import { msg } from "gt-react";
import { hasMacTools } from "./library";
import { modHiddenFromStore } from "./storeHidden";
import { modImages, modSummary } from "./ModArtwork";
import { discoverMods } from "../mods/modState";
import type { MessageResolver } from "~/i18n/messages";

// The Store's own mod picks. `search` narrows the Mods tab to the mod.
const picks = [
  { id: "photocraft-darkroom", name: msg("Darkroom Layout"), search: "darkroom" },
  { id: "figcraft-classic", name: msg("Classic UI"), search: "classic ui" },
  { id: "excalidraw-dark", name: msg("Fixed Dark Mode"), search: "dark mode" },
  { id: "excalidraw-code", name: msg("Code window"), search: "code window" },
  { id: "simple-sidebar", name: msg("Simple Sidebar"), search: "sidebar" },
  { id: "browser-element-picker", name: msg("Browser Element Picker"), search: "element" },
  { id: "photocraft-history", name: msg("History wipe"), search: "history" },
  {
    id: "mail-priority-inbox",
    name: msg("Priority Inbox"),
    search: "priority inbox",
    starter: true,
  },
  {
    id: "calendar-conflict-preview",
    name: msg("Conflict Preview"),
    search: "conflict",
    starter: true,
  },
] as const;

// Mods that can run on this device and have a real screenshot to show.
export function featuredMods(resolve: MessageResolver) {
  const starter = new Set(
    discoverMods("all")
      .filter((mod) => !modHiddenFromStore(mod) && !mod.requiresCatalog)
      .map((mod) => mod.id),
  );
  return picks.flatMap((pick) => {
    const image = modImages(pick.id)[0];
    const runnable = "starter" in pick ? starter.has(pick.id) : hasMacTools;
    return image && runnable
      ? [
          {
            key: `mod:${pick.id}`,
            id: pick.id,
            name: resolve(pick.name),
            pitch: modSummary(pick.id, resolve),
            image,
            search: pick.search,
          },
        ]
      : [];
  });
}
