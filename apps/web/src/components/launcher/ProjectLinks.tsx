import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { CodeXmlIcon, GlobeIcon } from "lucide-react";

// Only link to publisher landing pages we can identify. Projects without one
// use their own README, separate from the code browser.
const websites = new Map([
  ["super-productivity", "https://super-productivity.com/"],
  ["pixelorama", "https://www.oramainteractive.com/Pixelorama/"],
  ["readest", "https://readest.com/"],
  ["marimo", "https://marimo.io/"],
  ["drawdb", "https://www.drawdb.app/"],
  ["excalidraw", "https://excalidraw.com/"],
  ["hyperframes", "https://hyperframes.studio/"],
  ["opencode", "https://opencode.ai/"],
  ["orca", "https://orca.dev/"],
  ["blender", "https://www.blender.org/"],
  ["appflowy", "https://appflowy.com/"],
  ["mailspring", "https://getmailspring.com/"],
  ["dbeaver", "https://dbeaver.io/"],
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
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <a
        className="inline-flex items-center gap-1.5 py-1 transition-colors hover:text-foreground focus-visible:text-foreground"
        href={site || source + "#readme"}
        rel="noreferrer"
        target="_blank"
      >
        <GlobeIcon aria-hidden="true" className="size-3.5" />
        {site ? gt("Project website") : gt("Project README")}
      </a>
      <a
        className="inline-flex items-center gap-1.5 py-1 transition-colors hover:text-foreground focus-visible:text-foreground"
        href={source}
        rel="noreferrer"
        target="_blank"
      >
        <CodeXmlIcon aria-hidden="true" className="size-3.5" />
        {app ? gt("GitHub repository") : gt("Framework on GitHub")}
      </a>
    </div>
  );
}
