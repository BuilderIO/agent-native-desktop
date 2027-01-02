import storeModOrder from "../../../../../agent-native/upstream/packages/mods/desktop/store/store-mod-order.json";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { immichModListings, staticEditorListings } from "./developerToolsCatalog";
import { msg } from "gt-react";
import { supportsStoreMods } from "./library";
import type { rankListingMods } from "./storeCatalogSearch";
import { modImages } from "./ModArtwork";
import { sidebarListing } from "./SidebarModCard";
import { isPending, type ReviewedMod } from "./useReviewedMods";
import type { MessageResolver } from "~/i18n/messages";

const [figcraftLead = "figcraft-explode-layers", figcraftSecond = "figcraft-classic"] =
  storeModOrder.byApp.figcraft;

export const inlineModIds = [
  figcraftLead,
  "excalidraw-code",
  "squoosh-batch",
  figcraftSecond,
  "comfyui-trace-inputs",
  "photocraft-darkroom",
  "pdfcraft-find-blanks",
  "comfyui-compare-workflows",
  "chrome-devtools-responsive-bar",
  "svgedit-select-matching-paint",
];

// Artwork uses a slug. Native and developer tool listings use app-scoped IDs.
const picks = [
  ...immichModListings.map((mod) => ({
    id: mod.promoId,
    listingId: "immich:" + mod.id,
    appId: mod.appId,
    name: mod.name,
    search: mod.id.replace("-", " "),
  })),
  {
    id: "photocraft-darkroom",
    appId: "photocraft",
    name: msg("Darkroom Layout"),
    search: "darkroom",
  },
  {
    id: "posthog-pin-baseline",
    appId: "posthog",
    name: msg("Pin baseline"),
    search: "pin baseline",
  },
  {
    id: "hyperframes-zoom-clicks",
    appId: "hyperframes",
    name: msg("Zoom clicks"),
    search: "zoom clicks",
  },
  {
    id: "hyperframes-copy-chapters",
    appId: "hyperframes",
    name: msg("Copy chapters"),
    search: "copy chapters",
  },
  {
    id: "pdfcraft-find-blanks",
    appId: "pdfcraft",
    name: msg("Find blanks"),
    search: "find blanks",
  },
  {
    id: "pdfcraft-find-duplicates",
    appId: "pdfcraft",
    name: msg("Find duplicate pages"),
    search: "find duplicate pages remove repeated PDF pages",
  },
  {
    id: "pdfcraft-interleave-scans",
    appId: "pdfcraft",
    name: msg("Interleave scans"),
    search: "interleave scans",
  },
  {
    id: "pdfcraft-split-spreads",
    appId: "pdfcraft",
    name: msg("Split spreads"),
    search: "split spreads",
  },
  {
    id: "jspaint-mirror-brush",
    appId: "jspaint",
    name: msg("Mirror brush"),
    search: "mirror brush symmetry flip horizontal vertical paint",
  },
  {
    id: "jspaint-tile-preview",
    appId: "jspaint",
    name: msg("Tile preview"),
    search: "tile preview seamless pattern repeat 3x3 texture sprite",
  },
  {
    id: "deckcraft-estimate-pacing",
    appId: "deckcraft",
    name: msg("Estimate pacing"),
    search: "estimate pacing timing rehearsal speaking time presenter notes budget",
  },
  {
    id: "deckcraft-flag-overflow",
    appId: "deckcraft",
    name: msg("Flag overflow"),
    search: "flag overflow clipped text box slide sorter cut off layout",
  },
  {
    id: "wordcraft-find-repeats",
    appId: "wordcraft",
    name: msg("Find repeats"),
    search: "find repeats duplicate paragraphs repeated text proofread",
  },
  {
    id: "wordcraft-check-acronyms",
    appId: "wordcraft",
    name: msg("Check acronyms"),
    search: "check acronyms undefined abbreviations initials first use definitions",
  },
  {
    id: "designcraft-size-cover",
    appId: "designcraft",
    name: msg("Size cover"),
    search: "size cover book spine cover wrap bleed perfect binding folds trim",
  },
  {
    id: "designcraft-weigh-copies",
    appId: "designcraft",
    name: msg("Weigh copies"),
    search: "weigh copies paper mass gsm duplex print run shipping weight",
  },
  {
    id: "cadcraft-total-paths",
    appId: "cadcraft",
    name: msg("Total paths"),
    search: "total paths layer length takeoff cutting path totals perimeter polyline arcs",
  },
  {
    id: "cadcraft-group-circles",
    appId: "cadcraft",
    name: msg("Group circles"),
    search: "group circles diameter drill hole schedule radius centers count layers",
  },
  {
    id: "filmcraft-copy-chapters",
    appId: "filmcraft",
    name: msg("Copy chapters"),
    search: "copy chapters youtube timestamps timeline markers video",
  },
  {
    id: "filmcraft-zoom-clicks",
    appId: "filmcraft",
    name: msg("Zoom clicks"),
    search: "zoom clicks recording pointer cursor motion keyframes tutorial",
  },
  {
    id: "soundcraft-select-alternates",
    appId: "soundcraft",
    name: msg("Select alternates"),
    search: "select alternates midi every other note offbeat velocity pitch",
  },
  {
    id: "soundcraft-strum-chords",
    appId: "soundcraft",
    name: msg("Strum chords"),
    search: "strum chords midi roll guitar piano stagger chord notes",
  },
  {
    id: "materialcraft-find-dead-ends",
    appId: "materialcraft",
    name: msg("Find dead ends"),
    search: "find dead ends unused nodes disconnected graph branches outputs",
  },
  {
    id: "materialcraft-trace-impact",
    appId: "materialcraft",
    name: msg("Trace impact"),
    search: "trace impact connections downstream dependency paths graph outputs",
  },
  {
    id: "effectcraft-find-gaps",
    appId: "effectcraft",
    name: msg("Find gaps"),
    search: "find gaps uncovered frames empty timeline work area duration",
  },
  {
    id: "effectcraft-find-busy-frames",
    appId: "effectcraft",
    name: msg("Find busy frames"),
    search: "find busy frames concurrent layers overlap peak timeline work area",
  },
  {
    id: "gridcraft-unpivot-columns",
    appId: "gridcraft",
    name: msg("Unpivot columns"),
    search: "unpivot columns",
  },
  {
    id: "gridcraft-compare-sheets",
    appId: "gridcraft",
    name: msg("Compare sheets"),
    search: "compare sheets",
  },
  {
    id: "notecraft-show-backlinks",
    appId: "notecraft",
    name: msg("Show backlinks"),
    search: "show backlinks",
  },
  {
    id: "notecraft-find-broken-links",
    appId: "notecraft",
    name: msg("Find broken links"),
    search: "find broken links",
  },
  {
    id: "mailcraft-split-inbox",
    appId: "mailcraft",
    name: msg("Split inbox"),
    search: "split inbox",
  },
  {
    id: "mailcraft-check-audience",
    appId: "mailcraft",
    name: msg("Check audience"),
    search: "check audience",
  },
  {
    id: "vectorcraft-compare-gaps",
    appId: "vectorcraft",
    name: msg("Compare gaps"),
    search: "compare gaps",
  },
  {
    id: "vectorcraft-flag-fractional-edges",
    appId: "vectorcraft",
    name: msg("Flag fractional edges"),
    search: "flag fractional edges",
  },
  {
    id: "lightcraft-focus-peaking",
    appId: "lightcraft",
    name: msg("Focus peaking"),
    search: "focus peaking",
  },
  {
    id: "lightcraft-blink-compare",
    appId: "lightcraft",
    name: msg("Blink compare"),
    search: "blink compare",
  },
  {
    id: "lightcraft-darkroom",
    appId: "lightcraft",
    name: msg("Darkroom theme"),
    search: "darkroom",
  },
  {
    id: "solidcraft-check-bed-fit",
    appId: "solidcraft",
    name: msg("Check bed fit"),
    search: "check bed fit",
  },
  {
    id: "solidcraft-compare-blanks",
    appId: "solidcraft",
    name: msg("Compare blanks"),
    search: "compare blanks",
  },
  {
    id: "texturecraft-check-seams",
    appId: "texturecraft",
    name: msg("Check seams"),
    search: "check seams",
  },
  {
    id: "texturecraft-budget-maps",
    appId: "texturecraft",
    name: msg("Budget maps"),
    search: "budget maps",
  },
  {
    id: "zed-open-workspace",
    appId: "zed",
    name: msg("Open workspace"),
    search: "open workspace",
  },
  {
    id: "opendaw-strip-silence",
    appId: "opendaw",
    name: msg("Strip silence"),
    search: "strip silence",
  },
  {
    id: "posthog-rotate-dashboards",
    appId: "posthog",
    name: msg("Rotate dashboards"),
    search: "rotate dashboards",
  },
  {
    id: "opencode-diff-bookmarks",
    appId: "opencode",
    name: msg("Diff bookmarks"),
    search: "diff bookmarks",
  },
  {
    id: "mailspring-palette",
    appId: "mailspring",
    name: msg("Mail commands"),
    search: "mail commands",
    openDetail: true,
  },
  {
    id: "mailspring-smart-followups",
    appId: "mailspring",
    name: msg("Follow-up nudges"),
    search: "follow-up nudges",
    listingId: "mailspring:mailspring-smart-followups",
  },
  {
    id: "mailspring-split-inbox",
    appId: "mailspring",
    name: msg("Split inbox"),
    search: "split inbox",
    listingId: "mailspring:split-inbox",
  },
  {
    id: "mailspring-check-recipients",
    appId: "mailspring",
    name: msg("Check recipients"),
    search: "check recipients",
    openDetail: true,
  },
  {
    id: "opendesign-check-tap-targets",
    appId: "opendesign",
    name: msg("Check tap targets"),
    search: "check tap targets opendesign",
  },
  {
    id: "presenton-flag-overflow",
    appId: "presenton",
    name: msg("Flag overflow"),
    search: "flag overflow presenton",
  },
  {
    id: "actual-budget-check-balances",
    appId: "actual-budget",
    name: msg("Check balances"),
    search: "ynab json import verify account balances",
  },
  {
    id: "actual-budget-find-repeats",
    appId: "actual-budget",
    name: msg("Find possible duplicates"),
    search: "find duplicate payments transactions",
  },
  {
    id: "affine-export-markdown",
    appId: "affine",
    name: msg("Export everything"),
    search: "export all docs workspace markdown backup zip",
  },
  {
    id: "affine-reminders",
    appId: "affine",
    name: msg("Remind me"),
    search: "reminder due date task notification",
  },
  {
    id: "pireel-import-captions",
    appId: "pireel",
    name: msg("Import captions"),
    search: "import captions srt subtitles",
  },
  {
    id: "pireel-correct-all",
    appId: "pireel",
    name: msg("Find and replace"),
    search: "find and replace captions",
  },
  {
    id: "opendaw-select-alternates",
    appId: "opendaw",
    name: msg("Select alternates"),
    search: "select alternates",
  },
  {
    id: "openpencil-agent-mentions",
    appId: "openpencil",
    name: msg("Agent mentions"),
    search: "agent mentions",
  },
  {
    id: "openpencil-spacing-guides",
    appId: "openpencil",
    name: msg("Compare gaps"),
    search: "compare gaps",
  },
  {
    id: "openpencil-remap-fonts",
    appId: "openpencil",
    name: msg("Remap fonts"),
    search: "remap fonts replace typeface family weight semibold medium",
  },
  {
    id: "openpencil-stress-test-text",
    appId: "openpencil",
    name: msg("Stress test text"),
    search: "stress test text",
  },
  {
    id: "openpencil-preview-breakpoints",
    appId: "openpencil",
    name: msg("Preview breakpoints"),
    search: "preview breakpoints",
  },
  {
    id: "appflowy-agent-mentions",
    listingId: "appflowy:agent-mentions",
    appId: "appflowy",
    name: msg("Agent mentions"),
    search: "agent mentions",
  },
  {
    id: "pdfcraft-agent-mentions",
    appId: "pdfcraft",
    name: msg("Agent mentions"),
    search: "agent mentions",
    openDetail: true,
  },
  {
    id: "openpencil-simulate-colorblindness",
    appId: "openpencil",
    name: msg("Simulate colorblindness"),
    search: "simulate colorblindness",
  },
  {
    id: "openpencil-export-sets",
    appId: "openpencil",
    name: msg("Export sets"),
    search: "export sets",
  },
  {
    id: "openpencil-merge-shades",
    appId: "openpencil",
    name: msg("Merge shades"),
    search: "merge shades",
  },
  {
    id: "openpencil-copy-all-text",
    appId: "openpencil",
    name: msg("Copy all text"),
    search: "copy all text",
  },
  {
    id: "univer-agent-mentions",
    appId: "univer",
    name: msg("Agent mentions"),
    search: "agent mentions",
    openDetail: true,
  },
  {
    id: "univer-compare-sheets",
    appId: "univer",
    name: msg("Compare sheets"),
    search: "compare sheets",
  },
  {
    id: "univer-split-rows",
    appId: "univer",
    name: msg("Split rows"),
    search: "split rows",
  },
  {
    id: "univer-quick-pivot",
    appId: "univer",
    name: msg("Quick pivot"),
    search: "quick pivot",
  },
  {
    id: "univer-keep-latest",
    appId: "univer",
    name: msg("Keep latest"),
    search: "keep latest",
  },
  {
    id: "univer-highlight-duplicates",
    appId: "univer",
    name: msg("Highlight duplicates"),
    search: "highlight duplicates",
  },
  {
    id: "univer-formula-auditor",
    appId: "univer",
    name: msg("Audit formulas"),
    search: "audit formulas",
  },
  {
    id: "univer-unpivot-columns",
    appId: "univer",
    name: msg("Unpivot columns"),
    search: "unpivot columns",
  },
  {
    id: "univer-match-names",
    appId: "univer",
    name: msg("Match names"),
    search: "match names",
  },
  {
    id: "memos-carry-unfinished",
    listingId: "memos:carry-unfinished",
    appId: "memos",
    name: msg("Carry unfinished"),
    search: "carry unfinished",
  },
  {
    id: "memos-split-headings",
    listingId: "memos:split-headings",
    appId: "memos",
    name: msg("Split headings"),
    search: "split headings",
  },
  {
    id: "rscode-pr-map",
    appId: "rscode",
    listingId: "rscode:pr-map",
    name: msg("Pull Request Map"),
    search: "pull request map pr treemap diff review rscode",
  },
  {
    id: "rscode-peel-stack",
    appId: "rscode",
    listingId: "rscode:peel-stack",
    name: msg("Peel the Stack"),
    search: "peel the stack commit layers stacked diff review rscode",
  },
  {
    id: "brave-ask-my-tabs",
    listingId: "brave:ask-my-tabs",
    appId: "brave",
    name: msg("Compare selected tabs"),
    search: "compare selected tabs",
  },
  {
    id: "comfyui-compare-workflows",
    listingId: "comfyui:compare-workflows",
    appId: "comfyui",
    name: msg("Compare workflows"),
    search: "compare workflows",
  },
  {
    id: "comfyui-trace-inputs",
    listingId: "comfyui:trace-inputs",
    appId: "comfyui",
    name: msg("Trace inputs"),
    search: "trace inputs",
  },
  {
    id: "openclaw-prompt-preflight",
    listingId: "openclaw:prompt-preflight",
    appId: "openclaw",
    name: msg("Check before sending"),
    search: "check before sending",
  },
  {
    id: "openclaw-session-brief-export",
    listingId: "openclaw:session-brief-export",
    appId: "openclaw",
    name: msg("Copy a handoff"),
    search: "copy a handoff",
  },
  {
    id: "chrome-devtools-responsive-bar",
    listingId: "chrome-devtools:responsive-bar",
    appId: "chrome-devtools",
    name: msg("Responsive Viewport Bar"),
    search: "chrome devtools responsive viewport",
  },
  {
    id: "chrome-devtools-quick-ports",
    listingId: "chrome-devtools:quick-ports",
    appId: "chrome-devtools",
    name: msg("Quick Dev Server Presets"),
    search: "quick dev server presets",
  },
  {
    id: "plannotator-check-overlaps",
    listingId: "plannotator:check-overlaps",
    appId: "plannotator",
    name: msg("Check overlaps"),
    search: "check overlaps",
  },
  {
    id: "plannotator-check-anchors",
    listingId: "plannotator:check-anchors",
    appId: "plannotator",
    name: msg("Check anchors"),
    search: "check anchors",
  },
  ...staticEditorListings.map((mod) => ({
    ...mod,
    id: mod.promoId,
    listingId: mod.appId + ":" + mod.id,
  })),
  {
    id: "open-webui-compare-answers",
    listingId: "open-webui:compare-answers",
    appId: "open-webui",
    name: msg("Compare answers"),
    search: "compare answers",
  },
  {
    id: "open-webui-collect-code",
    listingId: "open-webui:collect-code",
    appId: "open-webui",
    name: msg("Collect code"),
    search: "collect code",
  },
  {
    id: "storybook-story-jump",
    listingId: "storybook:story-jump",
    appId: "storybook",
    name: msg("Quick Story Jump"),
    search: "quick story jump",
  },
  {
    id: "storybook-viewport-bar",
    listingId: "storybook:viewport-bar",
    appId: "storybook",
    name: msg("Responsive Viewport Bar"),
    search: "storybook responsive viewport",
  },
  {
    id: "svgedit-select-matching-paint",
    listingId: "svgedit:select-matching-paint",
    appId: "svgedit",
    name: msg("Select matching paint"),
    search: "select matching paint",
  },
  {
    id: "svgedit-merge-shades",
    listingId: "svgedit:merge-shades",
    appId: "svgedit",
    name: msg("Merge shades"),
    search: "svgedit merge shades",
  },
  {
    id: "graphviz-trace-branch",
    listingId: "graphviz:trace-branch",
    appId: "graphviz",
    name: msg("Trace branch"),
    search: "trace branch",
  },
  {
    id: "graphviz-shortest-route",
    listingId: "graphviz:shortest-route",
    appId: "graphviz",
    name: msg("Shortest route"),
    search: "shortest route",
  },
  {
    id: "dbgate-confirm-writes",
    listingId: "dbgate:confirm-writes",
    appId: "dbgate",
    name: msg("Confirm before writes"),
    search: "confirm delete update without where",
  },
  {
    id: "dbgate-explain-plan",
    listingId: "dbgate:explain-plan",
    appId: "dbgate",
    name: msg("Explain plan"),
    search: "explain query plan",
  },
  {
    id: "jsoncrack-create-patch",
    listingId: "jsoncrack:create-patch",
    appId: "jsoncrack",
    name: msg("Create patch"),
    search: "create patch rfc 6902",
  },
  {
    id: "jsoncrack-find-outliers",
    listingId: "jsoncrack:find-outliers",
    appId: "jsoncrack",
    name: msg("Find outliers"),
    search: "find outliers",
  },
  {
    id: "squoosh-batch",
    appId: "squoosh",
    name: msg("Compress multiple images"),
    search: "compress multiple images",
  },
  {
    id: "figcraft-explode-layers",
    appId: "figcraft",
    name: msg({ context: "FigCraft View menu command" })`Explode layers`,
    search: "explode layers",
  },
  { id: "figcraft-classic", appId: "figcraft", name: msg("Classic UI"), search: "classic ui" },
  {
    id: "figcraft-stress-test-text",
    appId: "figcraft",
    name: msg({ context: "FigCraft Text menu command" })`Stress test text`,
    search: "stress test text",
  },
  {
    id: "figcraft-compare-gaps",
    appId: "figcraft",
    name: msg({ context: "FigCraft View menu command" })`Compare gaps`,
    search: "compare gaps",
  },
  {
    id: "figcraft-check-tap-zones",
    appId: "figcraft",
    name: msg({ context: "FigCraft Dev Mode Measurements command" })`Check tap zones`,
    search: "check tap zones",
  },
  {
    id: "figcraft-pdf-page-order",
    appId: "figcraft",
    name: msg("PDF page order"),
    search: "pdf page order export selected frames",
  },
  {
    id: "excalidraw-run-diagram",
    appId: "excalidraw",
    name: sourcePackages["excalidraw-run-diagram"].manifest.title,
    search: "run diagram",
  },
  { id: "excalidraw-code", appId: "excalidraw", name: msg("Code window"), search: "code window" },
  { id: "simple-sidebar", appId: "t3", name: msg("Simple Sidebar"), search: "sidebar" },
  {
    id: "browser-element-picker",
    appId: "t3",
    name: msg("Browser Element Picker"),
    search: "element",
  },
  { id: "photocraft-history", appId: "photocraft", name: msg("History wipe"), search: "history" },
  {
    id: "photocraft-turbo",
    appId: "photocraft",
    name: sourcePackages["photocraft-turbo"].manifest.title,
    search: "photocraft turbo",
  },
  {
    id: "photocraft-layer-names",
    appId: "photocraft",
    name: msg("Find and replace layer names"),
    search: "find and replace layer names",
  },
  {
    id: "photocraft-check-fringes",
    appId: "photocraft",
    name: msg({ context: "PhotoCraft Select and Mask View Mode command" })`Check fringes`,
    search: "check fringes",
  },
] as const;

// Mods that can run on this device and have a real screenshot to show.
const pickOrder = new Map<string, number>(picks.map(({ id }, index) => [id, index]));
const syncedAppOrder = new Map<string, number>();
for (const ids of Object.values(storeModOrder.byApp)) {
  for (const [index, id] of ids.entries()) {
    if (!syncedAppOrder.has(id)) syncedAppOrder.set(id, index);
  }
}

export function storeModRank(id: string) {
  const synced = syncedAppOrder.get(id);
  if (synced !== undefined) return synced;
  const fallback = pickOrder.get(id);
  return fallback !== undefined ? 1000 + fallback : 1000 + picks.length;
}

export function featuredMods(
  resolve: MessageResolver,
  items: readonly ReviewedMod[],
  shuffle: <T>(items: readonly T[]) => readonly T[],
  listings: ReadonlyMap<string, ReturnType<typeof rankListingMods>[number]>,
  pickedIds: readonly string[],
) {
  const reviewed = new Map(items.map((item) => [sidebarListing(item).promoId, item]));
  return shuffle(picks).flatMap((pick) => {
    if (pick.appId === "t3") return [];
    const listing = "listingId" in pick ? listings.get(pick.listingId) : undefined;
    const item = "listingId" in pick ? undefined : reviewed.get(pick.id);
    if (!listing && !item) return [];
    // Don't promote an existing job. Keep a new Get in its original slot while it runs.
    if (
      item &&
      (item.appId !== pick.appId ||
        item.installed ||
        item.reopenRequired ||
        (isPending(item) && !pickedIds.includes(pick.id)))
    )
      return [];
    const image = modImages(pick.id)[0];
    const runnable = supportsStoreMods(pick.appId);
    return image && runnable
      ? [
          {
            key: `mod:${pick.id}`,
            id: pick.id,
            appId: pick.appId,
            name: resolve(pick.name),
            listing,
            item,
            search: pick.search,
            listingId: "listingId" in pick ? pick.listingId : pick.id,
          },
        ]
      : [];
  });
}
