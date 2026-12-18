import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import type { StoreLink } from "@t3tools/shared/storeLink";
import { STARTER_MODS } from "../onboarding/starterCatalog";

const site = "https://www.agent-native.com/apps/";

// Only published catalog IDs can become URLs. Never forward an account, local app, or patch ID.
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
    "opendaw",
    "posthog",
    "plannotator",
    "chrome-devtools",
    "storybook",
    "appflowy",
    "dbeaver",
    "clips",
    "design",
  ].map((id) => [id, id] as const),
  ["mail-2", "mail"],
  ["calendar-2", "calendar"],
  ["content-2", "docs"],
  ["merge-2", "merge"],
]);

// Some mod filters have no standalone public app page.
const modFilters = new Map([
  ...apps,
  ["dispatch", "agent-native"],
  ["meeting-notes-2", "meetings"],
]);

const nestedMods = new Map([
  ["content-promise-checklist", "content-2"],
  ["merge-review-draft-tray", "merge-2"],
  ["photocraft-comments", "photocraft"],
  ["figcraft:original-tabs", "figcraft"],
  ["dbeaver:assistant", "dbeaver"],
  ["appflowy:assistant", "appflowy"],
]);

const mods = new Map([
  ...STARTER_MODS.map(({ id }) => [id, id] as const),
  ...[
    ...nestedMods.keys(),
    "figcraft:agent-mentions",
    "photocraft:agent-mentions",
    "simple-sidebar",
    "browser-element-picker",
    "last-project",
    "excalidraw-dark",
    "excalidraw-slides",
    "excalidraw-frame-navigator",
    "figcraft-swatch-pinning",
    "figcraft-export-presets",
    "squoosh-presets",
    "photocraft-darkroom",
    "opencode-review",
    "posthog-dense",
    "super-productivity-focus3",
    "super-productivity-alltasks",
    "super-productivity-freshstart",
    "opendaw-count-in",
    "chrome-devtools:responsive-bar",
    "chrome-devtools:quick-ports",
    "storybook:story-jump",
    "storybook:viewport-bar",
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
  ["communication", "communication"],
  ["development", "develop"],
  ["data", "data"],
  ["creative", "creative"],
  ["media", "media"],
]);

function desktopId(mapping: Map<string, string>, slug: string) {
  for (const [id, published] of mapping) if (published === slug) return id;
  return undefined;
}

export function storeDestination(request: string | StoreLink | null) {
  if (!request || typeof request === "string") return { appId: request };
  const modId = "mod" in request ? desktopId(mods, request.mod) : undefined;
  const filter = "filter" in request ? request.filter : null;
  return {
    tab: request.tab,
    appId: "app" in request ? desktopId(apps, request.app) : modId && nestedMods.get(modId),
    modId,
    query: "query" in request ? request.query : "",
    collection: filter && request.tab === "apps" ? desktopId(categories, filter) : undefined,
    filter: filter && request.tab === "mods" ? desktopId(modFilters, filter) : undefined,
  };
}

export function appLink(id: string | undefined) {
  const slug = id && apps.get(id);
  return slug ? site + "store/" + slug + "/" : undefined;
}

export function modLink(id: string | undefined) {
  const slug = id && mods.get(id);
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
  const app = filter && modFilters.get(filter);
  const group = category && categories.get(category);
  if (tab === "mods" && app) params.set("app", app);
  if (tab === "apps" && group && !query) params.set("category", group);
  if (query) params.set("q", query);
  return site + "?" + params;
}
