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
  readonly appId: DeveloperToolId | "comfyui" | "memos" | "plannotator" | "syncthing" | "immich";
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

export const localWebModListings: readonly LocalWebModListing[] = [
  ...immichModListings,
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
    summary: msg("Start a linked draft with only the unchecked tasks from a memo."),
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
    summary: msg("Right-click a node to select everything that feeds it. Press Esc to clear."),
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
];

export function hasLocalWebListings(id: string) {
  return localWebModListings.some((mod) => mod.appId === id);
}
