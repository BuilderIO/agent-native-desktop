import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
} from "@agent-native/shell";
import { readStoreLink } from "@t3tools/shared/storeLink";
import { expect, it, vi } from "vite-plus/test";
import { STARTER_MODS } from "../onboarding/starterCatalog";
import { storeCollections } from "./storeCollections";
import { appLink, collectionLink, modLink, storeDestination } from "./storeLinks";

vi.mock("~/shortcuts/dispatcher", () => ({ dispatchMenuAction: vi.fn() }));
vi.mock("~/lib/utils", () => ({ randomUUID: vi.fn() }));

const base = "https://www.agent-native.com/apps/";
const protocol = "agentnative-app://store/";

// Independent public fixtures from agent-native 4c9470f6b9. Group IDs come from appGroups,
// not the freeform category label on each listing. Desktop can have additional listings.
const publicGroups = {
  productivity: "calendar super-productivity",
  documents:
    "appflowy memos wordcraft gridcraft univer deckcraft openslide pdfcraft notecraft stackedit readest",
  communication: "mail mailspring mailcraft clips",
  creative:
    "figcraft design photocraft openpencil excalidraw vectorcraft lightcraft designcraft comfyui squoosh sculta cadcraft solidcraft texturecraft materialcraft fontcraft stencilcraft pixelorama svgedit jspaint",
  media: "hyperframes filmcraft soundcraft opencut effectcraft loopcraft anicraft",
  develop: "code-server zed ghostty opencode openclaw t3 plannotator marimo",
  data: "dbeaver posthog drawdb mermaid graphviz markmap jsoncrack dbgate",
  utilities: "zen brave syncthing open-webui worldmonitor",
};
const publicApps = Object.values(publicGroups).flatMap((group) => group.split(" "));
const desktopId = (slug: string) => (slug === "mail" || slug === "calendar" ? slug + "-2" : slug);

it.each(publicApps)("round-trips the public %s detail and mod filter", (slug) => {
  const id = desktopId(slug);
  expect(storeDestination(readStoreLink(protocol + "app/" + slug)).appId).toBe(id);
  expect(appLink(id)).toBe(base + "store/" + slug + "/");
  const filter = "?tab=mods&app=" + slug;
  expect(storeDestination(readStoreLink(protocol + filter)).filter).toBe(id);
  expect(collectionLink("mods", "", null, id)).toBe(base + filter);
});

it("resolves every public group against Desktop listings without granting Get", async () => {
  const source = vi.fn();
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  vi.resetModules();
  try {
    const { editors, canGet, canImportEditor } = await import("./library");
    const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
    const groups = storeCollections(editors, entries);
    expect(new Set(publicApps).size).toBe(65);
    for (const [slug, listings] of Object.entries(publicGroups)) {
      const category = slug === "develop" ? "development" : slug;
      const query = "?tab=apps&category=" + slug;
      expect(storeDestination(readStoreLink(protocol + query)).collection).toBe(category);
      expect(collectionLink("apps", "", category)).toBe(base + query);
      const items = groups.find((group) => group.id === category)?.items ?? [];
      const ids = items.map((app) => ("appId" in app ? app.catalogId : app.id));
      expect(ids, slug).toEqual(expect.arrayContaining(listings.split(" ").map(desktopId)));
    }
    const editor = (id: string) => editors.find((app) => app.id === id)!;
    expect(canGet(editor("openslide"))).toBe(true);
    expect(canGet(editor("dbgate"))).toBe(true);
    expect(canGet(editor("mailspring"))).toBe(false);
    expect(canGet(editor("worldmonitor"))).toBe(false);
    const githubEditors = ["drawdb", "stackedit", "mermaid", "svgedit", "graphviz", "jsoncrack"];
    for (const id of githubEditors) {
      expect(canGet(editor(id))).toBe(true);
      expect(canImportEditor(editor(id))).toBe(false);
    }
    expect(source).not.toHaveBeenCalled();
    vi.resetModules();
    vi.stubGlobal("launcherPackages", { source, t3Supported: false, macToolsSupported: false });
    const restricted = await import("./library");
    for (const id of githubEditors) {
      const app = restricted.editors.find((entry) => entry.id === id)!;
      expect(restricted.canLaunch(app), id).toBe(true);
      expect(restricted.canGet(app)).toBe(false);
      expect(restricted.canImportEditor(app)).toBe(true);
      expect(restricted.supportsStoreMods(id)).toBe(false);
    }
    // Building these needs tools Desktop only downloads for Macs.
    for (const id of ["opendesign", "excalidraw", "squoosh", "posthog"]) {
      const app = restricted.editors.find((entry) => entry.id === id)!;
      expect(restricted.canGet(app), id).toBe(false);
      expect(restricted.canMakeMod(app), id).toBe(false);
    }
    // JS Paint is static files, so it works without them.
    const jspaint = restricted.editors.find((entry) => entry.id === "jspaint")!;
    expect(restricted.canGet(jspaint)).toBe(true);
    expect(restricted.supportsStoreMods("posthog")).toBe(false);
    expect(restricted.supportsStoreMods("opencode")).toBe(false);
    vi.resetModules();
    vi.stubGlobal("launcherPackages", {
      source,
      t3Supported: false,
      macToolsSupported: false,
      windowsSupported: true,
    });
    const windows = await import("./library");
    for (const id of ["drawdb", "mermaid", "stackedit", "svgedit", "graphviz"]) {
      const app = windows.editors.find((entry) => entry.id === id)!;
      expect(windows.canGet(app), id).toBe(true);
      expect(windows.canLaunch(app), id).toBe(true);
      expect(windows.usesLocalWeb(id), id).toBe(true);
      expect(windows.canImportEditor(app), id).toBe(false);
      expect(windows.supportsStoreMods(id), id).toBe(true);
    }
    for (const id of ["figcraft", "photocraft", "chrome-devtools", "storybook"]) {
      const app = windows.editors.find((entry) => entry.id === id)!;
      expect(windows.canGet(app), id).toBe(true);
      expect(windows.supportsStoreMods(id), id).toBe(true);
      expect(windows.canMakeMod(app), id).toBe(false);
    }
    for (const id of ["code-server", "opencode", "ghostty", "comfyui", "posthog", "presenton"]) {
      expect(windows.canGet(windows.editors.find((entry) => entry.id === id)!), id).toBe(false);
      expect(windows.supportsStoreMods(id), id).toBe(false);
    }
    for (const slug of ["t3", "zen", "brave", "zed", "ghostty"]) {
      const { appId } = storeDestination(readStoreLink(protocol + "app/" + slug));
      const app = restricted.editors.find((entry) => entry.id === appId)!;
      expect(restricted.canLaunch(app), slug).toBe(false);
      expect(restricted.canGet(app), slug).toBe(false);
    }
    expect(source).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("round-trips public mod aliases and nested details", () => {
  const aliases = [
    ["comfyui:trace-inputs", "comfyui-trace-inputs"],
    ["comfyui:compare-workflows", "comfyui-compare-workflows"],
    ["agent-inbox", "inbox"],
    ["syncthing:test-ignores", "syncthing-test-ignores"],
    ["figcraft-classic", "figcraft-classic-tools"],
    ["photocraft-history", "photocraft-history-wipe"],
    ["pdfcraft-ocr", "pdfcraft-compare-ocr"],
    ["hyperframes-narration", "hyperframes-linked-narration"],
    ["squoosh-batch", "squoosh-batch-compression"],
    ["excalidraw-code", "excalidraw-code-window"],
    ["code-server:route-comments", "code-server-route-comments"],
    ["dbeaver:compare-results", "dbeaver-compare-results"],
    ["dbeaver:copy-mermaid", "dbeaver-copy-mermaid"],
    ["memos:carry-unfinished", "memos-carry-unfinished"],
    ["memos:split-headings", "memos-split-headings"],
    ["dbeaver:assistant", "dbeaver-assistant"],
    ["mailspring:split-inbox", "mailspring-split-inbox"],
    ["mailspring:check-recipients", "mailspring-check-recipients"],
    ["figcraft:original-tabs", "figcraft-original-tabs"],
    ["appflowy:agent-mentions", "appflowy-agent-mentions"],
    ["appflowy:export-markdown", "appflowy-export-markdown"],
    ["appflowy:assistant", "appflowy-assistant"],
    ["figcraft:agent-mentions", "figcraft-agent-mentions"],
    ["figcraft:photo-copy", "figcraft-photo-copy"],
    ["photocraft:photo-fill", "photocraft-photo-fill"],
    ["figcraft:color-variants", "figcraft-color-variants"],
    ["photocraft:agent-mentions", "photocraft-agent-mentions"],
  ] as const;
  const direct = [
    "hyperframes-copy-chapters",
    "hyperframes-zoom-clicks",
    "univer-agent-mentions",
    "univer-quick-pivot",
    "univer-keep-latest",
    "univer-highlight-duplicates",
    "simple-sidebar",
    "thread-compaction",
    "j3-code",
    "foyer",
    "foyer-fleet",
    "foyer-activity",
    "workspace-panel",
    "image-switcher",
    "captains",
    "squoosh-crop-freely",
    "squoosh-choose-background",
    "squoosh-limit-size",
    "mail-priority-inbox",
    "calendar-conflict-preview",
    "browser-element-picker",
    "mail-split-pane",
    "calendar-focus-blocks",
    "mail-compose-dock",
    "mail-unanswered-questions",
    "calendar-meeting-briefs",
    "super-productivity-freshstart",
    "super-productivity-quick-capture",
    "super-productivity-focus3",
    "excalidraw-slides",
    "excalidraw-paste-table",
    "excalidraw-insert-equation",
    "last-project",
    "posthog-pin-baseline",
    "opendaw-strip-silence",
    "openslide-speaker-teleprompter",
    "openpencil-agent-mentions",
    "posthog-rotate-dashboards",
    "opencode-review",
    "opendesign-comments",
    "opendesign-check-tap-targets",
    "presenton-comments",
    "presenton-flag-overflow",
    "actual-budget-check-balances",
    "actual-budget-find-repeats",
    "pireel-import-captions",
    "pireel-correct-all",
    "photocraft-darkroom",
    "photocraft-turbo",
    "photocraft-layer-names",
    "figcraft-pdf-page-order",
    "figcraft-simulate-colorblindness",
    "figcraft-explode-layers",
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
    "excalidraw-run-diagram",
    "lightcraft-darkroom",
    "solidcraft-check-bed-fit",
    "solidcraft-compare-blanks",
    "texturecraft-check-seams",
    "texturecraft-budget-maps",
  ];
  for (const [id, slug] of [...aliases, ...direct.map((id) => [id, id] as const)]) {
    expect(modLink(id)).toBe(base + "?tab=mods&mod=" + slug);
    expect(storeDestination(readStoreLink(protocol + "mod/" + slug)).modId).toBe(id);
  }
  expect(storeDestination({ tab: "mods", mod: "code-server-route-comments" })).toMatchObject({
    appId: "code-server",
    modId: "code-server:route-comments",
  });
  expect(storeDestination({ tab: "mods", mod: "dbeaver-assistant" })).toMatchObject({
    appId: "dbeaver",
    modId: "dbeaver:assistant",
  });
});

it("keeps private IDs, unlisted destinations and actions out of public links", () => {
  expect(appLink("blood-browser")).toBeUndefined();
  for (const layout of ["chrome", "arc-sidebar"]) {
    expect(modLink("blood-browser:" + layout)).toBeUndefined();
    expect(storeDestination({ tab: "mods", mod: "blood-browser-" + layout }).missing).toBe("mod");
  }
  expect(appLink("local:private")).toBeUndefined();
  expect(modLink("photocraft-comments")).toBeUndefined();
  expect(modLink("t3:custom")).toBeUndefined();
  expect(storeDestination({ tab: "mods", localModId: "excalidraw-code" }).modId).toBe(
    "excalidraw-code",
  );
  expect(storeDestination({ tab: "mods", localModId: "t3:custom" }).modId).toBe("t3:custom");
  expect(storeDestination({ tab: "apps", app: "skyline" }).appId).toBeUndefined();
  expect(storeDestination(readStoreLink(protocol + "app/mail-2")).appId).toBeUndefined();
  expect(storeDestination(readStoreLink(protocol + "mod/private")).modId).toBeUndefined();
  expect(readStoreLink(protocol + "app/openslide?action=get")).toBeNull();
  expect(collectionLink("apps", "", "workspace")).toBe(base + "?tab=apps");
  expect(
    storeDestination(readStoreLink(protocol + "?tab=apps&category=private")).collection,
  ).toBeUndefined();
  expect(collectionLink("installed", "personal", null)).toBe(base + "?tab=apps");
  expect(collectionLink("mods", "", null, "private")).toBe(base + "?tab=mods");
});

it.each(["check-overlaps", "check-anchors"])("opens the Plannotator %s listing", (id) => {
  const modId = "plannotator:" + id;
  expect(modLink(modId)).toBe(base + "?tab=mods&mod=plannotator-" + id);
  expect(storeDestination(readStoreLink(protocol + "mod/plannotator-" + id))).toMatchObject({
    appId: "plannotator",
    modId,
  });
});

it.each(["compare-answers", "collect-code"])("opens the Open WebUI %s listing", (id) => {
  const modId = "open-webui:" + id;
  expect(modLink(modId)).toBe(base + "?tab=mods&mod=open-webui-" + id);
  expect(storeDestination(readStoreLink(protocol + "mod/open-webui-" + id))).toMatchObject({
    appId: "open-webui",
    modId,
  });
});

it.each([
  ["zen:little-browser", "zen-little-browser"],
  ["zen:command-center", "zen-command-center"],
  ["brave:command-center", "brave-command-center"],
  ["code-server:focus-workbench", "code-server-focus-workbench"],
  ["open-webui:prompt-starters", "open-webui-prompt-starters"],
  ["open-webui:answer-style", "open-webui-answer-style"],
])("leaves the Store open when following a retired %s link", (id, slug) => {
  expect(modLink(id)).toBeUndefined();
  expect(storeDestination(readStoreLink(protocol + "mod/" + slug))).toMatchObject({
    tab: "mods",
    modId: undefined,
  });
});

it("copies a global search without the previously selected category", () => {
  expect(collectionLink("apps", " photo & art ", "media")).toBe(
    "https://www.agent-native.com/apps/?tab=apps&q=photo+%26+art",
  );
});

it.each([
  ["content-2", "docs"],
  ["merge-2", "merge"],
  ["slack-2", "chat"],
  ["tasks-2", "tasks"],
  ["forms-2", "forms"],
  ["meeting-notes-2", "meetings"],
  ["decks-2", "slides"],
  ["decks-2", "decks"],
  ["slides", "slides"],
  ["dispatch", "agent-native"],
  ["future-2", "future"],
])("drops %s from public details and filters, preserving search", (id, slug) => {
  expect(appLink(id)).toBeUndefined();
  expect(storeDestination({ tab: "apps", app: slug }).appId).toBeUndefined();
  expect(collectionLink("mods", "tasks", null, id)).toBe(
    "https://www.agent-native.com/apps/?tab=mods&q=tasks",
  );
  const destination = storeDestination({ tab: "mods", filter: slug, query: "tasks" });
  expect(destination.filter).toBeUndefined();
  expect(destination.query).toBe("tasks");
});

it("only publishes starter mods for first-party Store listings", () => {
  for (const { id, appCatalogId } of STARTER_MODS) {
    const destination = storeDestination({ tab: "mods", mod: id });
    if (["mail-2", "calendar-2", "clips", "design"].includes(appCatalogId)) {
      expect(modLink(id)).toBe("https://www.agent-native.com/apps/?tab=mods&mod=" + id);
      expect(destination.modId).toBe(id);
    } else {
      expect(modLink(id)).toBeUndefined();
      expect(destination.modId).toBeUndefined();
      expect(destination.appId).toBeUndefined();
    }
  }
});

it.each(["rank-sharpness", "compare-details"])("opens the Immich %s listing", (id) => {
  const modId = "immich:" + id;
  expect(modLink(modId)).toBe(base + "?tab=mods&mod=immich-" + id);
  expect(storeDestination(readStoreLink(protocol + "mod/immich-" + id))).toMatchObject({
    appId: "immich",
    modId,
  });
});

it.each([
  ["drawdb", "copy-join"],
  ["drawdb", "find-unindexed-keys"],
  ["stackedit", "paste-table"],
  ["stackedit", "check-anchors"],
  ["mermaid", "rename-node"],
  ["mermaid", "number-edges"],
  ["svgedit", "select-matching-paint"],
  ["svgedit", "merge-shades"],
  ["graphviz", "trace-branch"],
  ["graphviz", "shortest-route"],
  ["jsoncrack", "create-patch"],
  ["dbgate", "confirm-writes"],
  ["dbgate", "explain-plan"],
  ["jsoncrack", "find-outliers"],
] as const)("opens the %s %s local web mod listing", (appId, id) => {
  const modId = `${appId}:${id}`;
  expect(modLink(modId)).toBe(`${base}?tab=mods&mod=${appId}-${id}`);
  expect(storeDestination(readStoreLink(`${protocol}mod/${appId}-${id}`))).toMatchObject({
    appId,
    modId,
  });
});
