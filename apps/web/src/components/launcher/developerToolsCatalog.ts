import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";

const DEVELOPER_TOOL_IDS = ["chrome-devtools", "storybook"] as const;
type DeveloperToolId = (typeof DEVELOPER_TOOL_IDS)[number];

export function isDeveloperToolApp(id: string): id is DeveloperToolId {
  return id === "chrome-devtools" || id === "storybook";
}

export interface LocalWebModListing {
  readonly id: string;
  readonly appId:
    | DeveloperToolId
    | "drawdb"
    | "stackedit"
    | "mermaid"
    | "comfyui"
    | "memos"
    | "plannotator"
    | "syncthing"
    | "immich"
    | "svgedit"
    | "graphviz"
    | "jsoncrack";
  readonly promoId: string;
  readonly name: string;
  readonly summary: string;
}

export const developerToolApps: readonly ArtcraftApp[] = [
  {
    id: "chrome-devtools",
    name: "Chrome DevTools",
    get summary() {
      return m(msg("Inspect local web pages with Chromium DevTools in an isolated session."));
    },
    get category() {
      return m(msg("Developer tools"));
    },
    url: "",
    source: "https://github.com/ChromeDevTools/devtools-frontend",
  },
  {
    id: "storybook",
    name: "Storybook",
    get summary() {
      return m(msg("Preview and verify isolated UI components from your running local Storybook."));
    },
    get category() {
      return m(msg("Developer tools"));
    },
    url: "",
    source: "https://github.com/storybookjs/storybook",
  },
];

export const immichModListings = [
  {
    id: "rank-sharpness",
    appId: "immich",
    promoId: "immich-rank-sharpness",
    name: msg("Rank sharpness"),
    summary: msg("See which near-duplicate has the clearest detail before choosing what to keep."),
  },
  {
    id: "compare-details",
    appId: "immich",
    promoId: "immich-compare-details",
    name: msg("Compare details"),
    summary: msg("Zoom into the same face in two photos at once and pick the better expression."),
  },
] as const;

export const staticEditorListings = [
  {
    id: "copy-join",
    appId: "drawdb",
    promoId: "drawdb-copy-join",
    name: msg("Copy join"),
    summary: msg(
      "Select two tables and choose Edit > Copy join to preview SQL through their foreign keys.",
    ),
    search: "sql join query foreign key shortest path related tables",
  },
  {
    id: "find-unindexed-keys",
    appId: "drawdb",
    promoId: "drawdb-find-unindexed-keys",
    name: msg("Find unindexed keys"),
    summary: msg(
      "Open Problems to find foreign keys missing an index that starts with the same columns in order.",
    ),
    search: "missing index composite foreign key leading column database performance",
  },
  {
    id: "paste-table",
    appId: "stackedit",
    promoId: "stackedit-paste-table",
    name: msg("Paste table"),
    summary: msg("Paste a range of spreadsheet cells into the editor to make a Markdown table."),
    search: "excel tsv spreadsheet google sheets rows columns markdown table",
  },
  {
    id: "check-anchors",
    appId: "stackedit",
    promoId: "stackedit-check-anchors",
    name: msg("Check anchors"),
    summary: msg(
      "Right-click a heading link in the preview to find broken links and jump to their Markdown.",
    ),
    search: "broken links markdown headings anchors jump",
  },
  {
    id: "rename-node",
    appId: "mermaid",
    promoId: "mermaid-rename-node",
    name: msg("Rename node"),
    summary: msg("Right-click a node ID in Code to rename its references without changing labels."),
    search: "refactor rename flowchart id references keep labels",
  },
  {
    id: "number-edges",
    appId: "mermaid",
    promoId: "mermaid-number-edges",
    name: msg("Number edges"),
    summary: msg(
      "Right-click the preview to see linkStyle numbers. Pick one to jump to its source, then press Escape to return.",
    ),
    search: "linkStyle edge numbers indices chain jump connector arrows",
  },
] as const;

export const localWebModListings: readonly LocalWebModListing[] = [
  ...immichModListings,
  ...staticEditorListings,
  {
    id: "check-overlaps",
    appId: "plannotator",
    promoId: "plannotator-check-overlaps",
    name: msg("Check overlaps"),
    summary: msg("Jump between edits that touch the same words before you send feedback."),
  },
  {
    id: "check-anchors",
    appId: "plannotator",
    promoId: "plannotator-check-anchors",
    name: msg("Check anchors"),
    summary: msg("Jump from a link that goes nowhere to its place in the Markdown."),
  },
  {
    id: "test-ignores",
    appId: "syncthing",
    promoId: "syncthing-test-ignores",
    name: msg("Test ignores"),
    summary: msg(
      "Paste relative paths in Ignore Patterns to see the first matching rule before saving.",
    ),
  },
  {
    id: "sync-help",
    appId: "syncthing",
    promoId: "syncthing-sync-help",
    name: msg("Copy a sync report"),
    summary: msg(
      "Open Help to check exactly what you’ll copy. Folder names, paths and device IDs stay private.",
    ),
  },
  {
    id: "split-headings",
    appId: "memos",
    promoId: "memos-split-headings",
    name: msg("Split headings"),
    summary: msg("Review and create a linked memo for each Markdown heading."),
  },
  {
    id: "carry-unfinished",
    appId: "memos",
    promoId: "memos-carry-unfinished",
    name: msg("Carry unfinished"),
    summary: msg("Copy unchecked tasks into a new memo linked to the original."),
  },
  {
    id: "compare-workflows",
    appId: "comfyui",
    promoId: "comfyui-compare-workflows",
    name: msg("Compare workflows"),
    summary: msg(
      "Open Workflow to compare seeds, steps, samplers and links with another JSON file.",
    ),
  },
  {
    id: "trace-inputs",
    appId: "comfyui",
    promoId: "comfyui-trace-inputs",
    name: msg("Trace inputs"),
    summary: msg("Right-click a node to select all the nodes that feed into it."),
  },
  {
    id: "responsive-bar",
    appId: "chrome-devtools",
    promoId: "chrome-devtools-responsive-bar",
    name: msg("Responsive Viewport Bar"),
    summary: msg(
      "Switch the inspected page between 390px mobile, 768px tablet and full width in one click.",
    ),
  },
  {
    id: "quick-ports",
    appId: "chrome-devtools",
    promoId: "chrome-devtools-quick-ports",
    name: msg("Quick Dev Server Presets"),
    summary: msg(
      "Fill common localhost ports (Vite, Next.js, Astro, Storybook) in one click without scanning.",
    ),
  },
  {
    id: "story-jump",
    appId: "storybook",
    promoId: "storybook-story-jump",
    name: msg("Quick Story Jump"),
    summary: msg(
      "Jump straight to any story from your local Storybook index directly from the top bar.",
    ),
  },
  {
    id: "viewport-bar",
    appId: "storybook",
    promoId: "storybook-viewport-bar",
    name: msg("Responsive Viewport Bar"),
    summary: msg(
      "Preview stories at 390px mobile, 768px tablet or full width right from the Storybook toolbar.",
    ),
  },
  {
    id: "select-matching-paint",
    appId: "svgedit",
    promoId: "svgedit-select-matching-paint",
    name: msg("Select matching paint"),
    summary: msg(
      "Select unlocked visible shapes with the same solid fill or stroke without touching gradients or inherited styles.",
    ),
  },
  {
    id: "merge-shades",
    appId: "svgedit",
    promoId: "svgedit-merge-shades",
    name: msg("Merge shades"),
    summary: msg(
      "Preview near-identical solid fills from the palette and consolidate them in one undo step.",
    ),
  },
  {
    id: "trace-branch",
    appId: "graphviz",
    promoId: "graphviz-trace-branch",
    name: msg("Trace branch"),
    summary: msg(
      "Right-click any rendered node to dim unreachable nodes without rewriting your DOT source. Press Escape to clear.",
    ),
  },
  {
    id: "shortest-route",
    appId: "graphviz",
    promoId: "graphviz-shortest-route",
    name: msg("Shortest route"),
    summary: msg(
      "Right-click a start node and pick a destination to highlight the fewest directed edges between them. Press Escape to clear.",
    ),
  },
  {
    id: "create-patch",
    appId: "jsoncrack",
    promoId: "jsoncrack-create-patch",
    name: msg("Create patch"),
    summary: msg(
      "Open Tools to generate and export an RFC 6902 JSON Patch edit list against pasted JSON.",
    ),
  },
  {
    id: "find-outliers",
    appId: "jsoncrack",
    promoId: "jsoncrack-find-outliers",
    name: msg("Find outliers"),
    summary: msg(
      "Right-click an array to jump to objects with missing keys or inconsistent value types. Press Escape to clear.",
    ),
  },
];

export function hasLocalWebListings(id: string) {
  return localWebModListings.some((mod) => mod.appId === id);
}
