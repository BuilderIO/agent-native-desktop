import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";

// Only link to publisher landing pages we can identify. Projects without one
// use their own README, separate from the code browser.
const websites = new Map([
  ["t3", "https://t3.codes/"],
  ["excalidraw", "https://excalidraw.com/"],
  ["hyperframes", "https://hyperframes.studio/"],
  ["orca", "https://orca.dev/"],
  ["blender", "https://www.blender.org/"],
  ["solidcraft", "https://solidcraft.io/"],
  ["notecraft", "https://notecraft.cloud/"],
  ["mailcraft", "https://mailcraft.work/"],
  ["artcraft", "https://getartcraft.com/"],
  ["markmap", "https://markmap.js.org/"],
  ["mermaid", "https://mermaid.js.org/"],
  ["stackedit", "https://stackedit.io/"],
  ["jsoncrack", "https://jsoncrack.com/"],
]);
const craftPages = new Set([
  "figcraft",
  "photocraft",
  "vectorcraft",
  "filmcraft",
  "lightcraft",
  "pdfcraft",
  "effectcraft",
  "designcraft",
  "wordcraft",
  "soundcraft",
  "deckcraft",
  "gridcraft",
  "cadcraft",
  "texturecraft",
  "materialcraft",
  "anicraft",
]);

export function ProjectLinks({ app }: { app?: ArtcraftApp }) {
  const gt = useGT();
  const site = app
    ? (websites.get(app.id) ??
      (craftPages.has(app.id) ? "https://getartcraft.com/apps/" + app.id : app.url))
    : "https://agent-native.com/";
  const source = app?.source ?? "https://github.com/BuilderIO/agent-native";
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-info">
      <a
        className="inline-flex items-center gap-1 hover:underline"
        href={site || source + "#readme"}
        rel="noreferrer"
        target="_blank"
      >
        {site ? gt("Project website") : gt("Project README")}
        <ExternalLinkIcon className="size-3" />
      </a>
      <a
        className="inline-flex items-center gap-1 hover:underline"
        href={source}
        rel="noreferrer"
        target="_blank"
      >
        {app ? gt("GitHub repository") : gt("Framework on GitHub")}
        <ExternalLinkIcon className="size-3" />
      </a>
    </div>
  );
}
