import { editorSourceSpecs } from "@agent-native/shell/editorSources";
import { desktopSourcePackages } from "@agent-native/shell/sourcePackages";
import { firstPartyStoreApps, type StoreLink } from "@t3tools/shared/storeLink";
import { storeStarterMods } from "../mods/modState";
import { localWebModListings } from "./developerToolsCatalog";
import { editors, isUnlistedApp } from "./library";
import { nativeDetailListings } from "./nativeDetailListings";
import { nativeExternalCatalog, nativeExternalDiscoveryMods } from "./nativeExternalClient";
import { reviewedListing } from "./reviewedEditorIdea";
import { runtimeMods } from "./runtimeMods";

const site = "https://www.agent-native.com/apps/";

const scoped = (mod: { appId: string; id: string }) => mod.appId + ":" + mod.id;

// Shown only on their app's page, so no Mods catalog lists them.
const appPageMods = [
  { appId: "appflowy", id: "assistant" },
  { appId: "mailspring", id: "split-inbox" },
  { appId: "mailspring", id: "check-recipients" },
];

// The website published these mods under another name.
const publishedAs = new Map([
  ["agent-inbox", "inbox"],
  ["figcraft-classic", "figcraft-classic-tools"],
  ["photocraft-history", "photocraft-history-wipe"],
  ["pdfcraft-ocr", "pdfcraft-compare-ocr"],
  ["hyperframes-narration", "hyperframes-linked-narration"],
  ["squoosh-batch", "squoosh-batch-compression"],
  ["excalidraw-code", "excalidraw-code-window"],
]);

type Links = {
  /** Listing ID to the name in its public link. */
  readonly apps: ReadonlyMap<string, string>;
  readonly mods: ReadonlyMap<string, string>;
  /** Mods whose link opens the page of the app they belong to. */
  readonly appOf: ReadonlyMap<string, string>;
};

// Every listing comes from the catalogs the Store renders, so a new app or mod needs no entry here.
// Account, local and patch IDs are never part of them.
let links: Links | undefined;
function storeLinks() {
  if (links) return links;
  const appOf = new Map(
    [...localWebModListings, ...nativeDetailListings, ...appPageMods].map((mod) => [
      scoped(mod),
      mod.appId,
    ]),
  );
  const ids = [
    ...storeStarterMods.map((mod) => mod.id),
    ...desktopSourcePackages.flatMap(({ manifest }) => (manifest.app === "t3" ? manifest.id : [])),
    ...editorSourceSpecs.flatMap((spec) =>
      [
        spec.reviewedPatchSha256,
        ...(spec.additionalReviewedPatches ?? []).map((patch) => patch.sha256),
      ].flatMap((digest) => {
        const { promoId } = reviewedListing(spec.id, spec.id + ":" + digest);
        return digest && !promoId.includes(digest) ? promoId : [];
      }),
    ),
    ...nativeExternalCatalog.flatMap((app) =>
      nativeExternalDiscoveryMods(app.id).map((mod) => scoped({ appId: app.id, id: mod.id })),
    ),
    ...editors.flatMap((app) =>
      Object.values(runtimeMods).flatMap((mod) =>
        mod !== runtimeMods.theme && mod.supports(app.id)
          ? scoped({ appId: app.id, id: mod.id })
          : [],
      ),
    ),
    "mailspring-smart-followups",
    ...appOf.keys(),
  ];
  links = {
    apps: new Map([
      ...editors.flatMap(({ id }) => (isUnlistedApp(id) ? [] : [[id, id] as const])),
      ...firstPartyStoreApps,
    ]),
    mods: new Map(ids.map((id) => [id, publishedAs.get(id) ?? id.replace(":", "-")] as const)),
    appOf,
  };
  return links;
}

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

function desktopId(mapping: ReadonlyMap<string, string>, slug: string) {
  for (const [id, published] of mapping) if (published === slug) return id;
  return undefined;
}

// Local mod selections can name an unpublished listing. Public links only resolve catalog slugs.
export type StoreRequest = string | StoreLink | { tab: "mods"; localModId: string } | null;

export function storeDestination(request: StoreRequest) {
  if (!request || typeof request === "string") return { appId: request };
  const { apps, mods, appOf } = storeLinks();
  const modId =
    "localModId" in request
      ? request.localModId
      : "mod" in request
        ? desktopId(mods, request.mod)
        : undefined;
  const appId = "app" in request ? desktopId(apps, request.app) : modId && appOf.get(modId);
  const filter = "filter" in request ? request.filter : null;
  return {
    tab: request.tab,
    appId,
    modId,
    // The link names a listing this version doesn't offer.
    missing:
      "app" in request && !appId
        ? ("app" as const)
        : "mod" in request && !modId
          ? ("mod" as const)
          : undefined,
    query: "query" in request ? request.query : "",
    collection: filter && request.tab === "apps" ? desktopId(categories, filter) : undefined,
    filter: filter && request.tab === "mods" ? desktopId(apps, filter) : undefined,
  };
}

export function officialAppSlug(id: string | undefined) {
  return id ? storeLinks().apps.get(id) : undefined;
}

export function officialModSlug(id: string | undefined) {
  return id ? storeLinks().mods.get(id) : undefined;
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
  const app = officialAppSlug(filter);
  const group = category && categories.get(category);
  if (tab === "mods" && app) params.set("app", app);
  if (tab === "apps" && group && !query) params.set("category", group);
  if (query) params.set("q", query);
  return site + "?" + params;
}
