import { staticEditorListings } from "./developerToolsCatalog";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { firstPartyStoreApps, type StoreLink } from "@t3tools/shared/storeLink";
import { storeStarterMods } from "../mods/modState";

const site = "https://www.agent-native.com/apps/";

// A published link identifies a listing. LauncherHome still checks what this device can open.
// Never forward an account, local app, or patch ID.
const apps = new Map([
  ...artcraftCatalog.map(({ id }) => [id, id] as const),
  ...[
    "t3",
    "opencode",
    "excalidraw",
    "squoosh",
    "super-productivity",
    "readest",
    "marimo",
    "drawdb",
    "mermaid",
    "jsoncrack",
    "stackedit",
    "svgedit",
    "jspaint",
    "graphviz",
    "hyperframes",
    "univer",
    "opendaw",
    "opendesign",
    "presenton",
    "actual-budget",
    "pireel",
    "posthog",
    "plannotator",
    "chrome-devtools",
    "storybook",
    "appflowy",
    "dbeaver",
    "memos",
    "openslide",
    "mailspring",
    "openpencil",
    "comfyui",
    "sculta",
    "pixelorama",
    "opencut",
    "code-server",
    "zed",
    "ghostty",
    "openclaw",
    "markmap",
    "zen",
    "brave",
    "syncthing",
    "immich",
    "open-webui",
    "worldmonitor",
    "musescore",
    "audacity",
    "kdenlive",
    "firefox",
    "chartdb",
    "mazanoke",
    "jan",
    "emdash",
    "yogurt",
    "opensky",
    "invokeai",
    "cap",
    "gimp",
    "inkscape",
    "material-maker",
    "frescobaldi",
    "libreoffice",
    "freecad",
    "thunderbird",
    "zettlr",
    "mucommander",
    "shotcut",
  ].map((id) => [id, id] as const),
  ...firstPartyStoreApps,
]);

const nestedMods = new Map([
  ...staticEditorListings.map((m) => [m.appId + ":" + m.id, m.appId] as const),
  ["immich:compare-details", "immich"],
  ["immich:rank-sharpness", "immich"],
  ["memos:carry-unfinished", "memos"],
  ["memos:split-headings", "memos"],
  ["code-server:route-comments", "code-server"],
  ["comfyui:compare-workflows", "comfyui"],
  ["comfyui:trace-inputs", "comfyui"],
  ["plannotator:check-overlaps", "plannotator"],
  ["plannotator:check-anchors", "plannotator"],
  ["open-webui:compare-answers", "open-webui"],
  ["open-webui:collect-code", "open-webui"],
  ["svgedit:select-matching-paint", "svgedit"],
  ["svgedit:merge-shades", "svgedit"],
  ["graphviz:trace-branch", "graphviz"],
  ["graphviz:shortest-route", "graphviz"],
  ["jsoncrack:create-patch", "jsoncrack"],
  ["jsoncrack:find-outliers", "jsoncrack"],
  ["figcraft:original-tabs", "figcraft"],
  ["figcraft:photo-copy", "figcraft"],
  ["photocraft:photo-fill", "photocraft"],
  ["figcraft:color-variants", "figcraft"],
  ["dbeaver:compare-results", "dbeaver"],
  ["dbeaver:copy-mermaid", "dbeaver"],
  ["dbeaver:assistant", "dbeaver"],
  ["mailspring:split-inbox", "mailspring"],
  ["mailspring:check-recipients", "mailspring"],
  ["appflowy:agent-mentions", "appflowy"],
  ["appflowy:export-markdown", "appflowy"],
  ["appflowy:assistant", "appflowy"],
]);

const mods = new Map([
  ...storeStarterMods.map(({ id }) => [id, id] as const),
  ...[
    ...nestedMods.keys(),
    "figcraft:agent-mentions",
    "photocraft:agent-mentions",
    "simple-sidebar",
    "browser-element-picker",
    "last-project",
    "excalidraw-dark",
    "excalidraw-slides",
    "excalidraw-paste-table",
    "excalidraw-insert-equation",
    "figcraft-swatch-pinning",
    "figcraft-export-presets",
    "figcraft-pdf-page-order",
    "figcraft-merge-shades",
    "figcraft-compare-gaps",
    "figcraft-stress-test-text",
    "figcraft-simulate-colorblindness",
    "figcraft-check-tap-zones",
    "figcraft-explode-layers",
    "squoosh-presets",
    "squoosh-crop-freely",
    "squoosh-choose-background",
    "squoosh-limit-size",
    "pdfcraft-agent-mentions",
    "excalidraw-export-grid",
    "excalidraw-highlight-words",
    "excalidraw-select-branch",
    "excalidraw-tidy-diagram",
    "excalidraw-run-diagram",
    "excalidraw-agent-mentions",
    "openpencil-agent-mentions",
    "openpencil-spacing-guides",
    "openpencil-remap-fonts",
    "openpencil-stress-test-text",
    "openpencil-preview-breakpoints",
    "openpencil-simulate-colorblindness",
    "openpencil-export-sets",
    "openpencil-merge-shades",
    "openpencil-copy-all-text",
    "univer-agent-mentions",
    "univer-compare-sheets",
    "univer-split-rows",
    "univer-quick-pivot",
    "univer-keep-latest",
    "univer-highlight-duplicates",
    "univer-formula-auditor",
    "univer-unpivot-columns",
    "univer-match-names",
    "openslide-agent-mentions",
    "openslide-skip-slides",
    "openslide-speaker-notes",
    "openslide-print-handouts",
    "openslide-loop-slides",
    "openslide-speaker-teleprompter",
    "hyperframes-zoom-clicks",
    "hyperframes-copy-chapters",
    "pdfcraft-find-blanks",
    "pdfcraft-find-duplicates",
    "pdfcraft-interleave-scans",
    "pdfcraft-split-spreads",
    "jspaint-mirror-brush",
    "jspaint-tile-preview",
    "deckcraft-estimate-pacing",
    "deckcraft-flag-overflow",
    "wordcraft-find-repeats",
    "wordcraft-check-acronyms",
    "designcraft-size-cover",
    "designcraft-weigh-copies",
    "cadcraft-total-paths",
    "cadcraft-group-circles",
    "filmcraft-copy-chapters",
    "filmcraft-zoom-clicks",
    "soundcraft-select-alternates",
    "soundcraft-strum-chords",
    "materialcraft-find-dead-ends",
    "materialcraft-trace-impact",
    "effectcraft-find-gaps",
    "effectcraft-find-busy-frames",
    "gridcraft-unpivot-columns",
    "gridcraft-compare-sheets",
    "notecraft-show-backlinks",
    "notecraft-find-broken-links",
    "mailcraft-split-inbox",
    "mailcraft-check-audience",
    "vectorcraft-compare-gaps",
    "vectorcraft-flag-fractional-edges",
    "lightcraft-focus-peaking",
    "lightcraft-blink-compare",
    "lightcraft-darkroom",
    "solidcraft-check-bed-fit",
    "solidcraft-compare-blanks",
    "texturecraft-check-seams",
    "texturecraft-budget-maps",
    "photocraft-darkroom",
    "photocraft-separate-texture",
    "photocraft-layer-names",
    "photocraft-check-fringes",
    "posthog-rotate-dashboards",
    "opencode-review",
    "opencode-diff-bookmarks",
    "mailspring-smart-followups",
    "super-productivity-focus3",
    "super-productivity-freshstart",
    "posthog-pin-baseline",
    "super-productivity-quick-capture",
    "opendaw-select-alternates",
    "opendaw-strip-silence",
    "opendesign-comments",
    "opendesign-check-tap-targets",
    "presenton-comments",
    "presenton-flag-overflow",
    "actual-budget-check-balances",
    "actual-budget-find-repeats",
    "pireel-import-captions",
    "pireel-correct-all",
    "chrome-devtools:responsive-bar",
    "chrome-devtools:quick-ports",
    "syncthing:test-ignores",
    "syncthing:sync-help",
    "storybook:story-jump",
    "storybook:viewport-bar",
    "zed:cursor-mode",
    "zed:compare-syntax",
    "zed:open-workspace",
    "musescore:find-parallels",
    "musescore:check-page-turns",
    "audacity:detect-plosives",
    "audacity:tame-sibilance",
    "kdenlive:cut-pauses",
    "kdenlive:vertical-copy",
    "shotcut:cut-pauses",
    "shotcut:vertical-copy",
  ].map((id) => [id, id.replace(":", "-")] as const),
  ["agent-inbox", "inbox"],
  ["figcraft-classic", "figcraft-classic-tools"],
  ["photocraft-history", "photocraft-history-wipe"],
  ["pdfcraft-ocr", "pdfcraft-compare-ocr"],
  ["hyperframes-narration", "hyperframes-linked-narration"],
  ["squoosh-batch", "squoosh-batch-compression"],
  ["excalidraw-code", "excalidraw-code-window"],
]);
const categories = new Map([
  ["productivity", "productivity"],
  ["documents", "documents"],
  ["communication", "communication"],
  ["development", "develop"],
  ["data", "data"],
  ["creative", "creative"],
  ["media", "media"],
  ["utilities", "utilities"],
]);

function desktopId(mapping: Map<string, string>, slug: string) {
  for (const [id, published] of mapping) if (published === slug) return id;
  return undefined;
}

// Local mod selections can name an unpublished listing. Public links only resolve catalog slugs.
export type StoreRequest = string | StoreLink | { tab: "mods"; localModId: string } | null;

export function storeDestination(request: StoreRequest) {
  if (!request || typeof request === "string") return { appId: request };
  const modId =
    "localModId" in request
      ? request.localModId
      : "mod" in request
        ? desktopId(mods, request.mod)
        : undefined;
  const filter = "filter" in request ? request.filter : null;
  return {
    tab: request.tab,
    appId: "app" in request ? desktopId(apps, request.app) : modId && nestedMods.get(modId),
    modId,
    query: "query" in request ? request.query : "",
    collection: filter && request.tab === "apps" ? desktopId(categories, filter) : undefined,
    filter: filter && request.tab === "mods" ? desktopId(apps, filter) : undefined,
  };
}

export function officialAppSlug(id: string | undefined) {
  return id ? apps.get(id) : undefined;
}

export function officialModSlug(id: string | undefined) {
  return id ? mods.get(id) : undefined;
}

export function appLink(id: string | undefined) {
  const slug = officialAppSlug(id);
  return slug ? site + "store/" + slug + "/" : undefined;
}

export function modLink(id: string | undefined) {
  const slug = officialModSlug(id);
  return slug ? site + "?tab=mods&mod=" + slug : undefined;
}

export function collectionLink(
  tab: string,
  search: string,
  category: string | null,
  filter?: string,
) {
  if (tab === "installed") return site + "?tab=apps";
  const query = search.trim();
  if (tab === "discover" && !query) return site;
  const params = new URLSearchParams({ tab: tab === "mods" ? "mods" : "apps" });
  const app = filter && apps.get(filter);
  const group = category && categories.get(category);
  if (tab === "mods" && app) params.set("app", app);
  if (tab === "apps" && group && !query) params.set("category", group);
  if (query) params.set("q", query);
  return site + "?" + params;
}
