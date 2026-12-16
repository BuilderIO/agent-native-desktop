import * as DateTime from "effect/DateTime";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { editorSourceSpecs } from "@agent-native/shell/editorSources";

export interface StoreApp {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly tagline: string;
  readonly mods: readonly string[];
}

export interface GitHubCandidate {
  readonly repo: string;
  readonly stars: number;
  readonly license: string | null;
  readonly pushedAt: string;
  readonly description: string;
  readonly importHint: string;
}

// English copy for Store apps that live outside the shared catalog. The Store UI keeps its own
// translated copy in apps/web/src/components/launcher; this is only for the chat search.
const extraApps: readonly Omit<StoreApp, "mods">[] = (
  [
    ["excalidraw", "Excalidraw", "Drawing", "Sketch diagrams and whiteboards."],
    ["t3", "T3", "Developer tools", "Customize the code editor and agent workspace."],
    [
      "super-productivity",
      "Super Productivity",
      "Productivity",
      "Plan tasks, block out time and track what you finish.",
    ],
    [
      "pixelorama",
      "Pixelorama",
      "Drawing",
      "Draw pixel art and animate sprites one frame at a time.",
    ],
    ["readest", "Readest", "Reading", "Read ebooks, highlight passages and take notes."],
    ["marimo", "marimo", "Developer tools", "Explore data in a reactive Python notebook."],
    [
      "drawdb",
      "drawDB",
      "Developer tools",
      "Model database tables and generate SQL from a diagram.",
    ],
    [
      "sculta",
      "Sculta",
      "3D",
      "Model 3D parts for web and printing, then export .glb, .stl or .step.",
    ],
    ["markmap", "Markmap", "Diagrams", "Turn Markdown outlines into interactive mind maps."],
    [
      "opencut",
      "OpenCut Classic",
      "Video",
      "Trim clips and arrange video, audio and titles on a timeline.",
    ],
    [
      "mermaid",
      "Mermaid Live Editor",
      "Diagrams",
      "Turn text into flowcharts and sequence diagrams.",
    ],
    ["squoosh", "Squoosh", "Photography", "Compress images and compare quality side by side."],
    ["worldmonitor", "World Monitor", "Data", "Explore the public news dashboard."],
    ["jsoncrack", "JSON Crack", "Data", "Explore JSON as an interactive graph."],
    ["stackedit", "StackEdit", "Writing", "Write Markdown with a live preview."],
    ["svgedit", "SVG-Edit", "Drawing", "Draw vector icons and edit SVG files."],
    ["jspaint", "JS Paint", "Drawing", "Paint with pixel brushes and a classic toolbox."],
    ["graphviz", "Graphviz Online", "Diagrams", "Render DOT graphs and export diagrams."],
  ] as ReadonlyArray<readonly [string, string, string, string]>
).map(([id, name, category, tagline]) => ({ id, name, category, tagline }));

const t3Mods = ["Simple Sidebar", "Browser Element Picker", "Inbox"];

function modsFor(id: string): readonly string[] {
  const reviewed =
    editorSourceSpecs
      .find((spec) => spec.id === id)
      ?.additionalReviewedPatches?.map((patch) => `${patch.name}: ${patch.description}`) ?? [];
  return id === "t3" ? [...t3Mods, ...reviewed] : reviewed;
}

const storeApps: readonly StoreApp[] = [
  ...artcraftCatalog.map(({ id, name, category, summary }) => ({
    id,
    name,
    category,
    tagline: summary,
  })),
  ...extraApps.filter((extra) => !artcraftCatalog.some((app) => app.id === extra.id)),
].map((app) => ({ ...app, mods: modsFor(app.id) }));

// Plain words people use for a job that the tagline words do not cover.
const synonyms: Readonly<Record<string, string>> = {
  psd: "photo image edit photoshop",
  photoshop: "photo image edit",
  word: "docx document write",
  docx: "document write",
  pdf: "document",
  diagram: "diagrams flowchart whiteboard sketch",
  notes: "note markdown write",
  slides: "presentation deck",
  figma: "design interface prototype",
};

const tokens = (text: string) => text.toLowerCase().match(/[a-z0-9.+#]+/g) ?? [];

export function searchStoreApps(query: string | undefined, category: string | undefined) {
  const wanted = category?.trim().toLowerCase();
  const pool = wanted
    ? storeApps.filter((app) => app.category.toLowerCase() === wanted)
    : storeApps;
  const words = tokens(query ?? "").flatMap((word) => [word, ...tokens(synonyms[word] ?? "")]);
  if (words.length === 0) return pool;
  return pool
    .map((app) => {
      const name = app.name.toLowerCase();
      const rest = `${app.id} ${app.tagline} ${app.category} ${app.mods.join(" ")}`.toLowerCase();
      const score = words.reduce(
        (sum, word) => sum + (name.includes(word) ? 3 : 0) + (rest.includes(word) ? 1 : 0),
        0,
      );
      return { app, score };
    })
    .filter((hit) => hit.score > 0)
    .toSorted((a, b) => b.score - a.score)
    .map((hit) => hit.app);
}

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

/** Active, well-starred open-source repos for the request, newest push first among equals. */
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
  if (!response.ok) return [];
  const body = (await response.json()) as GitHubSearchResponse;
  return (body.items ?? [])
    .filter((item) => !item.archived && !item.fork)
    .map((item) => ({
      repo: item.full_name,
      stars: item.stargazers_count,
      license:
        item.license?.spdx_id && item.license.spdx_id !== "NOASSERTION"
          ? item.license.spdx_id
          : null,
      pushedAt: item.pushed_at.slice(0, 10),
      description: (item.description ?? "").slice(0, 160),
      importHint: `Import from GitHub in the Store: ${item.full_name}`,
    }));
}
