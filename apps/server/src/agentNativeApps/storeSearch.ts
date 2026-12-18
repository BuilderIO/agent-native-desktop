import * as DateTime from "effect/DateTime";
import { firstPartyAppName } from "@agent-native/shell/appNames";
import { DESKTOP_WORKSPACES } from "@agent-native/shell/appProfile";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { editorSourceSpecs, isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";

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

const workspaceMeta: Readonly<Record<string, readonly [category: string, tagline: string]>> = {
  "mail-2": ["Communication", "Fully customizable email that syncs with Gmail."],
  "calendar-2": ["Productivity", "Fully customizable calendar that syncs with Google Calendar."],
  clips: ["Communication", "Record your screen and share a walkthrough."],
  design: ["Design", "Build apps on an infinite canvas."],
};

const workspaceMods: Readonly<Record<string, readonly string[]>> = {
  "mail-2": [
    "Priority Inbox: See the conversations that need your attention first.",
    "Split Reading Pane: Keep your inbox list open on the left while reading an email.",
    "Docked Compose: Keep your inbox in view while writing a new message.",
    "Unanswered questions: Check every question in a message before you reply.",
  ],
  "calendar-2": [
    "Focus Blocks: Find two-hour openings and review a focus block before saving it.",
    "Pre-Meeting Briefs: Generate a private prep brief directly from a calendar event.",
    "Conflict Preview: See overlapping events and preview a new time before you save.",
  ],
  zed: [
    "Assistant handoff & Git tasks: Adds selection/file assistant handoff and Git status tasks to Zed's task runner in its isolated profile.",
    "Focused editor defaults: Turns off telemetry, hides the minimap and enables autosave, format on save and Git tab status in Zed's isolated profile.",
  ],
  ghostty: [
    "Assistant scrollback & screen handoff: Binds Cmd+Shift+A and Cmd+Option+A to export terminal output for an assistant with an isolated handoff helper.",
    "macOS comfort & quick terminal: Sets Option as Alt, copy-on-select, balanced padding, subtle opacity and the Ctrl+` drop-down terminal in Ghostty's isolated config.",
  ],
  lapce: [
    "Focused editor defaults: Enables autosave, format on save, colored bracket pairs and whitespace guides in Lapce's isolated profile.",
    "Vim controls: Switches between normal and insert modes with Vim keybindings.",
    "Quiet workspace: Hides breadcrumbs, sticky headers and the open editors list.",
  ],
  codeedit: [
    "Focused editor defaults: Hides the minimap, dims inactive splits and shows an 80-column guide.",
    "Quiet workspace: Hides the jump bar and uses compact navigation with monochrome icons.",
    "Option as Meta: Uses Option as Meta in the terminal and keeps autosave on.",
  ],
  compositor: [
    "Match Mac appearance: Switches the editor between light and dark with macOS.",
    "Show Navigator: Shows a map of the canvas at 300% zoom or higher.",
  ],
  rustyfiles: [
    "Solid windows: Uses an opaque window background for better contrast.",
    "Media folders as tiles: Switches to tiles in folders that mostly contain photos or videos.",
  ],
  zen: [
    "Agent Split View: Open Zen beside your full Agent Native chat window with one click.",
    "Browser Command Center: Switch tabs, jump workspaces and run quick browser actions from one keyboard palette.",
    "Ask My Tabs: Choose open tabs to compare or summarize in Agent Native after reviewing what is shared.",
    "Website Redesign: Customize fonts, contrast and per-domain CSS on any site with one-click reset.",
    "Tab Cleanup: Review duplicate and inactive tabs, archive them safely before closing and restore anytime.",
    "Little Browser: Preview external links in a lightweight floating window and promote keepers to a full tab.",
    "Smart History: Search local browsing history by topic, site or date range without uploading data.",
    "Compact sidebar: Hide the sidebar until you hover over it. Keep the address bar visible.",
    "Right-hand tabs: Move the tab sidebar to the right edge of the window.",
    "Separate address bar: Give the full address its own toolbar above the page.",
  ],
  brave: [
    "Browser Command Center: Switch tabs, run quick actions and open Agent Native workflows from one keyboard palette.",
    "Ask My Tabs: Choose open Brave tabs to compare or summarize in Agent Native after reviewing what is shared.",
    "Vertical tabs: Move tabs to the left and show a button to switch layouts.",
    "Quiet toolbar and new tab: Hide promotional cards and the Rewards, Wallet, VPN and Leo shortcuts. Keep Shields visible.",
    "Compact tabs and bookmarks: Use smaller horizontal tabs and keep bookmarks in view.",
  ],
  univer: [
    "Ask about selection: Ask your agent about the cells you selected. You see exactly what is shared before it is sent.",
  ],
  "chrome-devtools": [
    "Responsive Viewport Bar: Switch the inspected page between 390px mobile, 768px tablet and full width in one click.",
    "Quick Dev Server Presets: Fill common localhost ports (Vite, Next.js, Astro, Storybook) in one click without scanning.",
  ],
  storybook: [
    "Quick Story Jump: Jump straight to any story from your local Storybook index directly from the top bar.",
    "Responsive Viewport Bar: Preview stories at 390px mobile, 768px tablet or full width right from the Storybook toolbar.",
  ],
  musescore: [
    "New score on launch: Open the new score wizard at startup. Recovering unfinished work comes first.",
  ],
  helio: [
    "Custom scale: Add a blues scale you can edit. Use this if you haven’t added custom scales yet.",
  ],
  audacity: [
    "New project on launch: Start with a blank project after first-time setup and any project recovery.",
    "Larger controls: Make text and controls 25% larger, or choose a size that suits you.",
  ],
};

type BaseStoreApp = Omit<StoreApp, "mods">;

const toBaseApps = (
  rows: ReadonlyArray<readonly [string, string, string, string]>,
): readonly BaseStoreApp[] =>
  rows.map(([id, name, category, tagline]) => ({ id, name, category, tagline }));

// English copy for live non-ArtCraft Store listings. Gated/retired/bookmark-only apps stay excluded.
const curatedExtraApps: readonly BaseStoreApp[] = toBaseApps([
  ["excalidraw", "Excalidraw", "Drawing", "Sketch diagrams and whiteboards."],
  [
    "zed",
    "Zed",
    "Developer tools",
    "Edit code in a native GPU-accelerated editor with an isolated profile.",
  ],
  [
    "ghostty",
    "Ghostty",
    "Developer tools",
    "Run a fast native macOS terminal with an isolated Agent-Native config.",
  ],
  [
    "lapce",
    "Lapce",
    "Developer tools",
    "Write code in a native editor with built-in Vim controls and an isolated profile.",
  ],
  [
    "codeedit",
    "CodeEdit",
    "Developer tools",
    "Edit projects in a native Swift editor with an isolated profile.",
  ],
  [
    "compositor",
    "Compositor",
    "Design",
    "Edit images on a zoomable canvas. Needs macOS 26 or later.",
  ],
  [
    "rustyfiles",
    "RustyFiles",
    "Productivity",
    "Browse and organize files in a native file manager. Needs macOS 26 or later.",
  ],
  [
    "zen",
    "Zen Browser",
    "Productivity",
    "Browse in workspaces with vertical tabs and split views.",
  ],
  [
    "brave",
    "Brave Browser",
    "Productivity",
    "Block trackers and ask Leo about the page you’re reading.",
  ],
  [
    "openpencil",
    "OpenPencil",
    "Design",
    "Turn Figma files into editable layouts, refine components and export React code.",
  ],
  [
    "openslide",
    "Open Slide",
    "Presentations",
    "Build interactive decks in React, refine individual slides and present from the same project.",
  ],
  [
    "appflowy",
    "AppFlowy",
    "Documents",
    "Write and organize notes and docs on this Mac. No account needed.",
  ],
  [
    "dbeaver",
    "DBeaver",
    "Developer tools",
    "Browse and query databases, and ask an assistant about selected SQL.",
  ],
  ["hyperframes", "HyperFrames", "Video", "Edit a video on a timeline and preview it locally."],
  [
    "opendaw",
    "openDAW",
    "Music",
    "Compose, sequence and mix music in a free open-source multitrack digital audio workstation.",
  ],
  [
    "musescore",
    "MuseScore Studio",
    "Audio",
    "Write sheet music, arrange full scores and audition parts on an Apple silicon Mac.",
  ],
  [
    "helio",
    "Helio",
    "Audio",
    "Sketch melodies and arrange music in a piano roll sequencer on an Apple silicon Mac.",
  ],
  [
    "audacity",
    "Audacity",
    "Audio",
    "Edit multitrack audio offline in an isolated workspace on an Apple silicon Mac.",
  ],
  [
    "plannotator",
    "Plannotator",
    "Developer tools",
    "Review a local Markdown plan and copy your notes.",
  ],
  [
    "chrome-devtools",
    "Chrome DevTools",
    "Developer tools",
    "Inspect local web pages with Chromium DevTools in an isolated session.",
  ],
  [
    "storybook",
    "Storybook",
    "Developer tools",
    "Preview and verify isolated UI components from your running local Storybook.",
  ],
  [
    "posthog",
    "PostHog",
    "Analytics",
    "Explore product analytics and dashboards from your PostHog Cloud project.",
  ],
  [
    "opencode",
    "OpenCode",
    "Developer tools",
    "Connect your own AI provider and let OpenCode work on a local project.",
  ],
  [
    "super-productivity",
    "Super Productivity",
    "Productivity",
    "Plan tasks, block out time and track what you finish.",
  ],
  ["squoosh", "Squoosh", "Photography", "Compress images and compare quality side by side."],
  ["drawdb", "drawDB", "Developer tools", "Model database tables and generate SQL from a diagram."],
  [
    "mermaid",
    "Mermaid Live Editor",
    "Diagrams",
    "Turn text into flowcharts and sequence diagrams.",
  ],
  ["jsoncrack", "JSON Crack", "Data", "Explore JSON as an interactive graph."],
  ["stackedit", "StackEdit", "Writing", "Write Markdown with a live preview."],
  ["svgedit", "SVG-Edit", "Drawing", "Draw vector icons and edit SVG files."],
  ["jspaint", "JS Paint", "Drawing", "Paint with pixel brushes and a classic toolbox."],
  ["graphviz", "Graphviz Online", "Diagrams", "Render DOT graphs and export diagrams."],
]);

const localWebApps: readonly BaseStoreApp[] = toBaseApps([
  [
    "memos",
    "Memos",
    "Productivity",
    "Capture quick notes and thoughts in a private notebook on this Mac.",
  ],
  [
    "code-server",
    "Code OSS",
    "Developer tools",
    "Edit a local project in Code OSS with Open VSX extensions and a private profile.",
  ],
  [
    "syncthing",
    "Syncthing",
    "Productivity",
    "Keep folders in step with your other devices, privately.",
  ],
  [
    "openclaw",
    "OpenClaw",
    "Developer tools",
    "Run a private local OpenClaw agent workspace and Control UI on this Mac.",
  ],
  [
    "open-webui",
    "Open WebUI",
    "Productivity",
    "Chat with AI models you connect, in a private workspace on this Mac.",
  ],
  ["comfyui", "ComfyUI", "Design", "Build image workflows from nodes, running on this Mac."],
]);

const univerStoreApps: readonly BaseStoreApp[] = toBaseApps([
  [
    "univer",
    "Univer Sheets",
    "Spreadsheets",
    "Build spreadsheets that save on this Mac and ask your agent about selected cells.",
  ],
]);

const liveWorkspaceApps: readonly BaseStoreApp[] = (DESKTOP_WORKSPACES[0]?.apps ?? []).flatMap(
  (app) => {
    const id = app.catalogId;
    if (!id || !firstPartyStoreApps.has(id)) return [];
    const meta = workspaceMeta[id];
    const [category, tagline] = meta ?? ["Workspace", app.description ?? ""];
    return [{ id, name: firstPartyAppName(id, app.displayName), category, tagline }];
  },
);

const liveArtcraftApps: readonly BaseStoreApp[] = artcraftCatalog
  .filter((app) => app.web || isSourceEditableEditor(app.id))
  .map(({ id, name, category, summary }) => ({ id, name, category, tagline: summary }));

function modsFor(id: string): readonly string[] {
  const seen = new Set<string>();
  const mods: string[] = [];
  const add = (title: string, summary: string) => {
    const key = title.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    mods.push(`${title}: ${summary}`);
  };
  for (const pkg of Object.values(sourcePackages)) {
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
  return mods;
}

const dedupedBaseApps: BaseStoreApp[] = [];
const seenIds = new Set<string>();
for (const app of [
  ...liveArtcraftApps,
  ...curatedExtraApps,
  ...univerStoreApps,
  ...localWebApps,
  ...liveWorkspaceApps,
]) {
  if (app.id === "t3" || seenIds.has(app.id)) continue;
  seenIds.add(app.id);
  dedupedBaseApps.push(app);
}

const storeApps: readonly StoreApp[] = dedupedBaseApps.map((app) => ({
  ...app,
  mods: modsFor(app.id),
}));

const searchAliases: Readonly<Record<string, readonly string[]>> = {
  "code-server": ["VS Code", "vscode", "Visual Studio Code"],
  "chrome-devtools": [
    "devtools",
    "inspector",
    "chromium",
    "console",
    "network",
    "dom",
    "css",
    "localhost",
  ],
  storybook: ["stories", "components", "design system", "ui workshop", "csf3", "localhost"],
  zen: ["Arc", "Aside", "Firefox", "browser"],
  lapce: ["Vim", "Rust editor", "Sublime Text", "code editor"],
  codeedit: ["Xcode", "Swift editor", "code editor"],
  compositor: ["Pixelmator", "zoomable canvas"],
  rustyfiles: ["Finder", "file manager", "files"],
  brave: ["Chrome", "Chromium", "browser"],
  opendaw: ["DAW", "Ableton", "Ableton Live", "Logic Pro", "GarageBand", "synth", "music studio"],
  musescore: ["Sibelius", "Finale", "Dorico", "sheet music", "music notation", "score"],
  helio: ["FL Studio", "piano roll", "MIDI sequencer", "sequencer"],
  audacity: ["Adobe Audition", "waveform", "audio editor", "podcast editor", "multitrack audio"],
};

// Plain words people use for a job that the tagline words do not cover.
const synonyms: Readonly<Record<string, string>> = {
  psd: "photo image edit photoshop",
  photoshop: "photo image edit",
  word: "docx document write",
  docx: "document write",
  pdf: "document",
  excel: "xlsx spreadsheet formulas",
  spreadsheet: "xlsx formulas",
  diagram: "diagrams flowchart whiteboard sketch",
  notes: "note markdown write",
  slides: "presentation deck",
  figma: "design interface prototype",
  sql: "database tables query",
  gmail: "email mail inbox",
  daw: "music audio synth studio sequence mix",
  ableton: "daw music audio studio",
  garageband: "daw music audio studio",
};

const STOP_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "the",
  "for",
  "to",
  "of",
  "in",
  "on",
  "with",
  "and",
  "or",
  "my",
  "me",
  "i",
  "app",
  "apps",
  "tool",
  "tools",
  "mod",
  "mods",
  "store",
]);

const tokens = (text: string) => text.toLowerCase().match(/[a-z0-9.+#]+/g) ?? [];

const tokenMatches = (haystack: readonly string[], word: string) =>
  haystack.some((token) =>
    word.length <= 2 ? token === word : token === word || token.startsWith(word),
  );

export function searchStoreApps(query: string | undefined, category: string | undefined) {
  const wanted = category?.trim().toLowerCase();
  const pool = wanted
    ? storeApps.filter((app) => app.category.toLowerCase() === wanted)
    : storeApps;
  const raw = tokens(query ?? "");
  if (raw.length === 0) return pool;
  const meaningful = raw.filter((word) => !STOP_WORDS.has(word));
  if (meaningful.length === 0) return pool;
  const words = meaningful.flatMap((word) => [word, ...tokens(synonyms[word] ?? "")]);
  return pool
    .map((app) => {
      const nameTokens = tokens(`${app.name} ${(searchAliases[app.id] ?? []).join(" ")}`);
      const restTokens = tokens(`${app.id} ${app.tagline} ${app.category} ${app.mods.join(" ")}`);
      const score = words.reduce(
        (sum, word) =>
          sum + (tokenMatches(nameTokens, word) ? 3 : 0) + (tokenMatches(restTokens, word) ? 1 : 0),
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
      importHint: `Import from GitHub in the Store: ${item.full_name}`,
    }));
}
