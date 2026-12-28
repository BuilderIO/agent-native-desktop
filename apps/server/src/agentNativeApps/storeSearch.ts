import {
  localWebModListings,
  guestModListings,
  nativeToolListings,
} from "@t3tools/shared/storeModListings";
import { ownToolQuestion } from "@t3tools/shared/appActionApproval";
import * as DateTime from "effect/DateTime";
import { firstPartyAppName, T3_APP_ID, T3_APP_NAME } from "@agent-native/shell/appNames";
import { DESKTOP_WORKSPACES, GUEST_STARTER_APPS } from "@agent-native/shell/appProfile";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import {
  editorSourceById,
  editorSourceSpecs,
  isSourceEditableEditor,
} from "@agent-native/shell/editorSources";
import { desktopSourcePackages } from "@agent-native/shell/sourcePackages";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";

import {
  workspaceMeta,
  workspaceMods,
  type StoreApp,
  type BaseStoreApp,
  createStoreCatalog,
} from "@t3tools/shared/storeSearch";
export type { StoreApp };
export interface GitHubCandidate {
  readonly repo: string;
  readonly stars: number;
  readonly license: string | null;
  readonly pushedAt: string;
  readonly description: string;
  readonly importHint: string;
}

const liveWorkspaceApps: readonly BaseStoreApp[] = (DESKTOP_WORKSPACES[0]?.apps ?? []).flatMap(
  (app) => {
    const id = app.catalogId;
    if (!id || !firstPartyStoreApps.has(id)) return [];
    const meta = workspaceMeta[id];
    const [category, tagline] = meta ?? ["Workspace", app.description ?? ""];
    return [{ id, name: firstPartyAppName(id, app.displayName), category, tagline }];
  },
);

const liveArtcraftApps: readonly BaseStoreApp[] = [
  ...artcraftCatalog
    .filter((app) => app.web || isSourceEditableEditor(app.id))
    .map(({ id, name, category, summary }) => ({ id, name, category, tagline: summary })),
  {
    id: "gimp",
    name: "GIMP",
    category: "Photography",
    tagline: "Retouch photos, paint with layers and build custom filters on your Mac.",
  },
  {
    id: "inkscape",
    name: "Inkscape",
    category: "Design",
    tagline: "Draw logos, icons and multipage SVG illustrations on your Mac.",
  },
  {
    id: "material-maker",
    name: "Material Maker",
    category: "3D",
    tagline: "Build procedural textures and 3D materials from connected blocks.",
  },
  {
    id: "frescobaldi",
    name: "Frescobaldi",
    category: "Audio",
    tagline: "Write and preview LilyPond sheet music from plain text on your Mac.",
  },
];

const guestIds = Object.keys(GUEST_STARTER_APPS) as Array<keyof typeof GUEST_STARTER_APPS>;
function modsFor(id: string) {
  const seen = new Set<string>();
  const mods: { id?: string; title: string; summary: string }[] = [];
  const add = (title: string, summary: string, modId?: string) => {
    const key = title.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    mods.push({ ...(modId && { id: modId }), title, summary });
  };
  for (const pkg of desktopSourcePackages) {
    if (pkg.manifest.app === id) add(pkg.manifest.title, pkg.manifest.summary);
  }
  const spec = editorSourceSpecs.find((entry) => entry.id === id);
  for (const patch of spec?.additionalReviewedPatches ?? []) {
    add(patch.name, patch.description);
  }
  for (const mod of workspaceMods[id] ?? []) {
    const [title = mod, ...rest] = mod.split(": ");
    add(title, rest.join(": "));
  }
  for (const mod of nativeToolListings) {
    if (mod.appId === id) add(mod.name, mod.summary, mod.id);
  }
  for (const mod of localWebModListings) {
    if (mod.appId === id) add(mod.name, mod.summary, mod.id);
  }
  for (const modId of guestIds) {
    if (GUEST_STARTER_APPS[modId] !== id) continue;
    const mod = guestModListings[modId];
    add(mod.name, mod.summary, modId);
  }
  return mods;
}

// Shared listings can arrive before their login behavior is ready for Desktop.
const listed = (id: string) => id !== "anarlog";
const catalog = createStoreCatalog({
  liveArtcraftApps,
  liveWorkspaceApps,
  // Exclude hidden mods before the catalog ranks and caps suggestions at three.
  modsFor: (id) => (listed(id) ? modsFor(id) : []),
  t3Id: T3_APP_ID,
  t3Name: T3_APP_NAME,
});

export const storeSearchCatalog = catalog.storeSearchCatalog.filter((app) => listed(app.id));
export const searchStoreApps: typeof catalog.searchStoreApps = (query, category) =>
  catalog.searchStoreApps(query, category).filter((app) => listed(app.id));
export const suggestStoreMods = catalog.suggestStoreMods;

function storeModTitle(appId: string, modId: string) {
  const listed = storeSearchCatalog
    .find((app) => app.id === appId)
    ?.mods.find((mod) => mod.id === modId)?.title;
  if (listed !== undefined || !modId.startsWith(`${appId}:`)) return listed;
  const digest = modId.slice(appId.length + 1);
  return (
    editorSourceById(appId)?.additionalReviewedPatches?.find((patch) => patch.sha256 === digest)
      ?.name ??
    desktopSourcePackages.find(
      ({ manifest, patchId }) => manifest.app === appId && patchId === digest,
    )?.manifest.title
  );
}

const MAX_NAMED_MODS = 3;

const storeNames = {
  app: (id: string) =>
    storeSearchCatalog.find((entry) => entry.id === id)?.name ??
    (/^[\w.-]{1,40}$/.test(id) ? id : "another app"),
  mods: (app: string | undefined, mods: readonly string[]) => {
    const named = mods
      .flatMap((mod) => (app === undefined ? [] : (storeModTitle(app, mod) ?? [])))
      .slice(0, MAX_NAMED_MODS);
    const unnamed = mods.length - named.length;
    const other = named.length > 0 ? "other " : "";
    return new Intl.ListFormat("en", { type: "conjunction" }).format([
      ...named,
      ...(unnamed === 0 ? [] : [`${unnamed} ${other}${unnamed === 1 ? "mod" : "mods"}`]),
    ]);
  },
};

/** `ownToolQuestion` with the names Apps & Mods shows. */
export const describeStoreCall = (tool: string, input: unknown): string =>
  ownToolQuestion(tool, input, storeNames);

interface GitHubSearchResponse {
  readonly items?: ReadonlyArray<{
    readonly full_name: string;
    readonly stargazers_count: number;
    readonly license: { readonly spdx_id: string | null } | null;
    readonly pushed_at: string;
    readonly description: string | null;
    readonly archived?: boolean;
    readonly fork?: boolean;
  }>;
}

/**
 * Active, well-starred open-source repos for the request, newest push first among equals. Sends
 * `query` to GitHub: call it only with terms the person approved. Rejects when GitHub is unreachable
 * so "nothing found" is never confused with "could not search".
 */
export async function searchGitHubApps(
  query: string,
  fetchImpl: typeof fetch,
  nowMs: number,
): Promise<readonly GitHubCandidate[]> {
  const since = DateTime.formatIsoDate(DateTime.makeUnsafe(nowMs - 365 * 24 * 60 * 60 * 1000));
  const q = `${query} in:name,description,readme stars:>200 pushed:>${since} archived:false fork:false`;
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=5`;
  const response = await fetchImpl(url, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "agent-native-desktop" },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`GitHub search failed (${response.status})`);
  const body = (await response.json()) as GitHubSearchResponse;
  return (body.items ?? [])
    .filter(
      (item) =>
        !item.archived &&
        !item.fork &&
        Boolean(item.license?.spdx_id && item.license.spdx_id !== "NOASSERTION"),
    )
    .map((item) => ({
      repo: item.full_name,
      stars: item.stargazers_count,
      license: item.license?.spdx_id ?? null,
      pushedAt: item.pushed_at.slice(0, 10),
      description: (item.description ?? "").slice(0, 160),
      importHint: `Import from GitHub in Apps & Mods: ${item.full_name}`,
    }));
}
