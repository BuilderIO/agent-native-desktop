import { rankStore } from "@t3tools/shared/storeSearch";
import * as DateTime from "effect/DateTime";
import { firstPartyAppName, T3_APP_ID, T3_APP_NAME } from "@agent-native/shell/appNames";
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
  appflowy: ["Ask an assistant about selected text: Ask about a selection on a page."],
  dbeaver: [
    "Ask an assistant about SQL: Ask about selected SQL in the editor.",
    "Query studio: See more of your SQL and results with fewer toolbar buttons and compact, striped rows.",
  ],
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
  "code-server": [
    "Ask about selected code: Copy selected code and its file name for chat from the context menu or Command Palette.",
  ],
  drawdb: [
    "Copy join: Select two tables and choose Edit > Copy join to preview SQL through their foreign keys.",
    "Find unindexed keys: Open Problems to find foreign keys missing an index that starts with the same columns in order.",
  ],
  stackedit: [
    "Paste table: Paste a range of spreadsheet cells into the editor to make a Markdown table.",
    "Check anchors: Right-click a heading link in the preview to find broken links and jump to their Markdown.",
  ],
  mermaid: [
    "Rename node: Right-click a node ID in Code to rename its references without changing labels.",
    "Number edges: Right-click the preview to see linkStyle numbers. Pick one to jump to its source, then press Escape to return.",
  ],
  plannotator: [
    "Check overlaps: Jump between edits that touch the same words before you send feedback.",
    "Check anchors: Jump from a link that goes nowhere to its place in the Markdown.",
  ],
  syncthing: [
    "Copy a sync report: Check the report in Help before copying it without folder names, paths or device IDs.",
    "Test ignores: Paste relative paths in Ignore Patterns to see the first matching rule before saving.",
  ],
  zed: [
    "Open workspace: Open a VS Code workspace file in Zed.",
    "Ask from Zed: Save selected code with its file name and line number from Zed’s task runner.",
    "Focused editor defaults: Turns off telemetry, hides the minimap and enables autosave, format on save and Git tab status in Zed's isolated profile.",
    "Minimal focus workspace: Hide tabs, breadcrumbs and extra panels for focused editing.",
  ],
  ghostty: [
    "Suggest commands: natural-language-terminal opens AI chat for shell commands with ⌘I. ⌘K still clears the terminal.",
    "Fix errors: fix-this-error opens help for a selected error with ⇧⌘I.",
    "Toggle tabs: toggle-tabs switches between the two most recent tabs with ⌘B.",
    "Assistant scrollback & screen handoff: assistant-handoff binds Cmd+Shift+A and Cmd+Option+A to export terminal output for an assistant with an isolated handoff helper.",
    "macOS comfort & quick terminal: macos-comfort sets Option as Alt, copy-on-select, balanced padding, subtle opacity and the Ctrl+` drop-down terminal in Ghostty's isolated config.",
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
    "Ask across tabs: Choose pages and edit exactly what goes to your assistant.",
    "Site reading styles: Save a type size and contrast setting for one site.",
    "Archive idle tabs: Close duplicate and idle tabs in one pass and restore them later.",
    "Find a past visit: Search a site within a date range from your keyboard.",
    "Snooze tabs: Send a research tab away until tomorrow morning and have it reopen in its workspace.",
    "Link scrolling: Scroll two versions of a document together in split view.",
    "Compact sidebar: Hide the sidebar until you hover over it. Keep the address bar visible.",
    "Right-hand tabs: Move the tab sidebar to the right edge of the window.",
    "Separate address bar: Give the full address its own toolbar above the page.",
    "Arc-style command bar: Float the address bar and hide the sidebar until needed.",
  ],
  brave: [
    "Compare selected tabs: Check the sources and wording before sharing a question.",
    "Vertical tabs: Move tabs to the left and show a button to switch layouts.",
    "Quiet toolbar and new tab: Hide promotional cards and the Rewards, Wallet, VPN and Leo shortcuts. Keep Shields visible.",
    "Compact tabs and bookmarks: Use smaller horizontal tabs and keep bookmarks in view.",
  ],
  univer: [
    "Ask about selection: Ask your agent about the cells you selected. You see exactly what is shared before it is sent.",
  ],
  openclaw: [
    "Check before sending: Spot a risky action in your prompt before it runs.",
    "Copy a handoff: Take a clean summary of this session into another workspace.",
  ],
  immich: [
    "Library shortcuts: Open Photos, Albums or Favorites with Alt + Shift + 1, 2 or 3.",
    "Selection focus: Dim unselected thumbnails while choosing photos.",
    "Blur thumbnails: Reveal a thumbnail by pointing at it or focusing it with the keyboard.",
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
    "Find parallels: Step through parallel 5ths and octaves between two parts using native selection.",
    "Check page turns: Jump to part page breaks with too little rest to turn the page.",
  ],
  helio: [
    "Custom scale: Add a blues scale you can edit. Use this if you haven’t added custom scales yet.",
    "Arpeggio patterns: Try five arpeggio patterns on selected chords.",
  ],
};

type BaseStoreApp = Omit<StoreApp, "mods">;

const toBaseApps = (
  rows: ReadonlyArray<readonly [string, string, string, string]>,
): readonly BaseStoreApp[] =>
  rows.map(([id, name, category, tagline]) => ({ id, name, category, tagline }));

// English copy for live non-ArtCraft Store listings. Gated/retired/bookmark-only apps stay excluded.
const curatedExtraApps: readonly BaseStoreApp[] = toBaseApps([
  [T3_APP_ID, T3_APP_NAME, "Developer tools", "Customize the code editor and agent workspace."],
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
    "opendesign",
    "OpenDesign",
    "Design",
    "Explore a prototype, inspect its code and pin questions to individual elements.",
  ],
  [
    "openslide",
    "Open Slide",
    "Presentations",
    "Build interactive decks in React, refine individual slides and present from the same project.",
  ],
  [
    "presenton",
    "Presenton",
    "Presentations",
    "Edit slide content and layouts, then ask for feedback on a specific slide.",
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
  [
    "hyperframes",
    "HyperFrames",
    "Video",
    "Edit video on a timeline and play it back on your device.",
  ],
  [
    "pireel",
    "Pireel",
    "Video",
    "Edit video on a timeline with captions and export an MP4 on your Mac. No hosted AI or transcription.",
  ],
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
    "VS Code (Open Source)",
    "Developer tools",
    "Open-source VS Code editor with a built-in terminal, Git and Open VSX extensions.",
  ],
  [
    "syncthing",
    "Syncthing",
    "Productivity",
    "Keep folders in step with your other devices, privately.",
  ],
  [
    "immich",
    "Immich",
    "Photography",
    "Keep a private photo and video library on x64 Linux with a running local Docker Engine and Docker Compose 2.23.1 or later.",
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

function modsFor(id: string) {
  const seen = new Set<string>();
  const mods: { title: string; summary: string }[] = [];
  const add = (title: string, summary: string) => {
    const key = title.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    mods.push({ title, summary });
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
  if (seenIds.has(app.id)) continue;
  seenIds.add(app.id);
  dedupedBaseApps.push(app);
}

export const storeSearchCatalog = dedupedBaseApps.map((app) => ({
  ...app,
  mods: modsFor(app.id),
}));

const listings = storeSearchCatalog.map(({ mods, ...app }) => {
  const listing: StoreApp = {
    ...app,
    mods: mods.map(({ title, summary }) => `${title}: ${summary}`),
  };
  return {
    listing,
    id: app.id,
    name: app.name,
    text: [app.id, app.tagline, app.category, ...listing.mods].join(" "),
    mods: mods.map((mod) => mod.title),
  };
});

export function searchStoreApps(query: string | undefined, category: string | undefined) {
  const wanted = category?.trim().toLowerCase();
  const pool = wanted
    ? listings.filter(({ listing }) => listing.category.toLowerCase() === wanted)
    : listings;
  return rankStore(pool, query ?? "", (row) => row).map((row) => row.listing);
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
