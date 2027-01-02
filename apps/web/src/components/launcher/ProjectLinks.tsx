import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { CodeXmlIcon, GlobeIcon, StarIcon } from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import snapshot from "./stars.json";

const frameworkRepo = "BuilderIO/agent-native";
const stars: Readonly<Record<string, number>> = snapshot.stars;
// Repositories added after the snapshot, with the day each was counted.
const countedLater: Readonly<Record<string, string>> = {
  "context-dot-dev/blood-browser": "2026-12-31",
  "dbgate/dbgate": "2026-12-28",
  "rokartur/rscode": "2027-01-02",
};
const compactCount = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
export const repo = (app: ArtcraftApp) => app.source.replace(/^https:\/\/github\.com\//, "");
export const starCount = (app?: ArtcraftApp) =>
  app && repo(app) !== frameworkRepo ? stars[app.id === "t3" ? app.id : repo(app)] : undefined;
export function GitHubStars({ app }: { readonly app: ArtcraftApp }) {
  const gt = useGT();
  const count = starCount(app);
  if (count === undefined) return null;
  const later = countedLater[repo(app)];
  const date = later && later > snapshot.asOf ? later : snapshot.asOf;
  const description = gt`${{ count: count.toLocaleString() }} GitHub stars on ${{ date }}`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums" />
        }
      >
        <span className="sr-only">{description}</span>
        <StarIcon aria-hidden="true" className="size-3" />
        <span aria-hidden="true">{compactCount.format(count)}</span>
      </TooltipTrigger>
      <TooltipPopup>{description}</TooltipPopup>
    </Tooltip>
  );
}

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
  ["openclaw", "https://openclaw.ai/"],
  ["memos", "https://usememos.com/"],
  ["code-server", "https://coder.com/docs/code-server"],
  ["chrome-devtools", "https://developer.chrome.com/docs/devtools/"],
  ["storybook", "https://storybook.js.org/"],
  ["syncthing", "https://syncthing.net/"],
  ["immich", "https://immich.app/"],
  ["open-webui", "https://openwebui.com/"],
  ["comfyui", "https://www.comfy.org/"],
  ["orca", "https://orca.dev/"],
  ["sculta", "https://sculta.org/"],
  ["appflowy", "https://appflowy.com/"],
  ["mailspring", "https://getmailspring.com/"],
  ["dbeaver", "https://dbeaver.io/"],
  ["zen", "https://zen-browser.app/"],
  ["brave", "https://brave.com/"],
  ["zed", "https://zed.dev/"],
  ["rscode", "https://rscode.app/"],
  ["ghostty", "https://ghostty.org/"],
  ["lapce", "https://lap.dev/"],
  ["codeedit", "https://www.codeedit.app/"],
  ["drawio", "https://github.com/jgraph/drawio-desktop"],
  ["compositor", "https://github.com/robbietilton/Compositor"],
  ["bruno", "https://github.com/usebruno/bruno"],
  ["rustyfiles", "https://github.com/gelenmedya/rustyfiles"],
  ["musescore", "https://musescore.org/"],
  ["hex", "https://anoma.ly/hex"],
  ["helio", "https://helio.fm/"],
  ["audacity", "https://www.audacityteam.org/"],
  ["kdenlive", "https://kdenlive.org/"],
  ["gimp", "https://www.gimp.org/"],
  ["inkscape", "https://inkscape.org/"],
  ["material-maker", "https://www.materialmaker.org/"],
  ["frescobaldi", "https://frescobaldi.org/"],
  ["shotcut", "https://www.shotcut.org/"],
  ["mixxx", "https://mixxx.org/"],
  ["libreoffice", "https://www.libreoffice.org/"],
  ["freecad", "https://www.freecad.org/"],
  ["thunderbird", "https://www.thunderbird.net/"],
  ["zettlr", "https://www.zettlr.com/"],
  ["mucommander", "https://www.mucommander.com/"],
  ["solidcraft", "https://solidcraft.io/"],
  ["notecraft", "https://notecraft.cloud/"],
  ["mailcraft", "https://mailcraft.work/"],
  ["artcraft", "https://getartcraft.com/"],
  ["markmap", "https://markmap.js.org/"],
  ["mermaid", "https://mermaid.js.org/"],
  ["stackedit", "https://stackedit.io/"],
  ["jsoncrack", "https://jsoncrack.com/"],
  ["dbgate", "https://dbgate.org/"],
  ["firefox", "https://www.firefox.com/en-US/"],
  ["chartdb", "https://chartdb.io/"],
  ["mazanoke", "https://github.com/civilblur/mazanoke"],
  ["jan", "https://jan.ai/"],
  ["emdash", "https://emdash.com/"],
  ["yogurt", "https://yogurt.so/"],
  ["opensky", "https://github.com/saadkamal/opensky"],
  ["invokeai", "https://invoke.ai/"],
  ["cap", "https://cap.so/"],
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
  const source = app?.source ?? "https://github.com/" + frameworkRepo;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <a
        className="inline-flex items-center gap-1.5 py-1 transition-colors hover:text-foreground focus-visible:text-foreground"
        href={site || source + "#readme"}
        rel="noreferrer"
        target="_blank"
      >
        <GlobeIcon aria-hidden="true" className="size-3.5" />
        {site ? gt`Project website` : gt`Project README`}
      </a>
      <a
        className="inline-flex items-center gap-1.5 py-1 transition-colors hover:text-foreground focus-visible:text-foreground"
        href={source}
        rel="noreferrer"
        target="_blank"
      >
        <CodeXmlIcon aria-hidden="true" className="size-3.5" />
        {!app
          ? gt`Framework on GitHub`
          : source.startsWith("https://github.com/")
            ? gt`GitHub repository`
            : new URL(source).hostname}
      </a>
    </div>
  );
}
