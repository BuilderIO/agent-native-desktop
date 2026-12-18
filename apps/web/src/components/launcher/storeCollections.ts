import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";

type App = ArtcraftApp | ShellAppEntry;

// These are display priorities, never registrations. Only match the entries that
// this device can browse. IDs are stable across languages and workspace renames.
const collections = [
  {
    id: "productivity",
    title: msg("Productivity"),
    apps: [
      "appflowy",
      "memos",
      "open-webui",
      "zen",
      "syncthing",
      "calendar-2",
      "content-2",
      "openslide",
      "super-productivity",
      "stackedit",
      "brave",
      "readest",
      "presenton",
      "pdfcraft",
      "notecraft",
      "wordcraft",
      "gridcraft",
      "univer",
      "deckcraft",
    ],
  },
  {
    id: "communication",
    title: msg("Communication"),
    apps: ["mail-2", "clips", "mailcraft"],
  },
  {
    id: "development",
    title: msg("Developer tools"),
    apps: [
      "code-server",
      "zed",
      "ghostty",
      "opencode",
      "openclaw",
      "t3",
      "drawdb",
      "plannotator",
      "jsoncrack",
      "marimo",
    ],
  },
  {
    id: "data",
    title: msg("Data and diagrams"),
    apps: ["dbeaver", "posthog", "forms-2", "mermaid", "graphviz", "markmap", "worldmonitor"],
  },
  {
    id: "creative",
    title: msg("Creative tools"),
    apps: [
      "excalidraw",
      "figcraft",
      "design",
      "photocraft",
      "openpencil",
      "sculta",
      "comfyui",
      "squoosh",
      "opendesign",
      "pixelorama",
      "svgedit",
      "jspaint",
      "vectorcraft",
      "lightcraft",
      "designcraft",
      "cadcraft",
      "texturecraft",
      "materialcraft",
      "solidcraft",
      "fontcraft",
      "stencilcraft",
    ],
  },
  {
    id: "media",
    title: msg("Audio and video"),
    apps: [
      "hyperframes",
      "filmcraft",
      "soundcraft",
      "opencut",
      "effectcraft",
      "loopcraft",
      "anicraft",
    ],
  },
];

function storeId(app: App) {
  return "appId" in app ? app.catalogId : app.id;
}

export function storeCollections(
  available: readonly ArtcraftApp[],
  workspace: readonly ShellAppEntry[],
) {
  const remaining = new Set<App>([...available, ...workspace]);
  const sections = collections.map(({ id, title, apps }) => {
    const items = [...remaining]
      .filter((app) => apps.includes(storeId(app) ?? ""))
      .sort((a, b) => apps.indexOf(storeId(a)!) - apps.indexOf(storeId(b)!));
    for (const app of items) remaining.delete(app);
    return { id, title: m(title), items };
  });
  // New listings remain visible even before they receive a collection.
  sections.push(
    {
      id: "other",
      title: m(msg("Open-source apps")),
      items: available.filter((app) => remaining.has(app)),
    },
    {
      id: "workspace",
      title: m(msg("In your workspace")),
      items: workspace.filter((app) => remaining.has(app)),
    },
  );
  return sections.filter(({ items }) => items.length > 0);
}
