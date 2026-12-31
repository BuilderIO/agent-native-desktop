import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";

type App = ArtcraftApp | ShellAppEntry;

// These are display priorities, never registrations. Only match the entries that
// this device can browse. IDs are stable across languages and workspace renames.
const collections = [
  {
    id: "creative",
    title: msg("Creative tools"),
    apps: [
      "figcraft",
      "design",
      "photocraft",
      "immich",
      "openpencil",
      "opendesign",
      "drawio",
      "excalidraw",
      "vectorcraft",
      "lightcraft",
      "designcraft",
      "comfyui",
      "squoosh",
      "sculta",
      "cadcraft",
      "solidcraft",
      "texturecraft",
      "materialcraft",
      "fontcraft",
      "stencilcraft",
      "pixelorama",
      "svgedit",
      "jspaint",
      "compositor",
      "mazanoke",
      "invokeai",
      "gimp",
      "inkscape",
      "material-maker",
      "freecad",
    ],
  },
  {
    id: "development",
    title: msg("Developer tools"),
    apps: [
      "t3",
      "code-server",
      "chrome-devtools",
      "storybook",
      "bruno",
      "zed",
      "lapce",
      "codeedit",
      "ghostty",
      "opencode",
      "openclaw",
      "orca",
      "merge-2",
      "plannotator",
      "marimo",
      "emdash",
    ],
  },
  {
    id: "media",
    title: msg("Audio and video"),
    apps: [
      "opendaw",
      "musescore",
      "hex",
      "handy",
      "meetily",
      "openwhispr",
      "helio",
      "audacity",
      "kdenlive",
      "shotcut",
      "hyperframes",
      "pireel",
      "filmcraft",
      "soundcraft",
      "opencut",
      "effectcraft",
      "loopcraft",
      "anicraft",
      "yogurt",
      "cap",
      "frescobaldi",
    ],
  },
  {
    id: "documents",
    title: msg("Documents and notes"),
    apps: [
      "content-2",
      "appflowy",
      "memos",
      "wordcraft",
      "gridcraft",
      "univer",
      "deckcraft",
      "decks-2",
      "openslide",
      "presenton",
      "pdfcraft",
      "notecraft",
      "brain-2",
      "stackedit",
      "readest",
      "libreoffice",
      "zettlr",
    ],
  },
  {
    id: "data",
    title: msg("Data and diagrams"),
    apps: [
      "dbeaver",
      "dbgate",
      "posthog",
      "analytics-2",
      "drawdb",
      "mermaid",
      "graphviz",
      "markmap",
      "jsoncrack",
      "chartdb",
    ],
  },
  {
    id: "utilities",
    title: msg("Browsers and utilities"),
    apps: [
      "zen",
      "brave",
      "firefox",
      "blood-browser",
      "jan",
      "opensky",
      "rustyfiles",
      "syncthing",
      "open-webui",
      "worldmonitor",
      "mucommander",
    ],
  },
  {
    id: "communication",
    title: msg("Communication"),
    apps: ["mail-2", "slack-2", "mailspring", "mailcraft", "clips", "skyline", "thunderbird"],
  },
  {
    id: "productivity",
    title: msg("Productivity"),
    apps: [
      "calendar-2",
      "actual-budget",
      "affine",
      "super-productivity",
      "forms-2",
      "meeting-notes-2",
      "voice-2",
    ],
  },
];

/** Every app a category lists, in display order. */
export const categorizedAppIds: readonly string[] = collections.flatMap(({ apps }) => apps);

export function storeId(app: App) {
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
