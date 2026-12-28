import { shuffled } from "@agent-native/shell/storeShuffle";
import {
  featuredOrder,
  featuredAppIds,
} from "../../../../../agent-native/upstream/packages/mods/desktop/store/storeTiers";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import type { MessageResolver } from "~/i18n/messages";
import { featureImage } from "./StoreArt";
import { msg } from "gt-react";

import { canGet, canImportEditor, canLaunch, editors } from "./library";

import { canHighlight, mixCraft } from "./storeMix";

export const featuredCount = featuredAppIds.length;

const desktopPitches = {
  memos: msg("Capture an idea now. Find it later by tag."),
  comfyui: msg("Build an image workflow one node at a time."),
  zen: msg("A Firefox-based browser with workspaces and split views."),
  openpencil: msg("Design screens and .fig files on a local canvas."),
  univer: msg("Edit spreadsheets built on an open-source engine."),
  "code-server": msg("An open-source VS Code you can customize."),
  openslide: msg("Build React slide decks with your coding agent."),
  openclaw: msg("An open-source AI assistant that runs on your own computer."),
  ghostty: msg("A fast, GPU-accelerated terminal with a native interface."),
  opendesign: msg("Make design prototypes with your own coding agent."),
  brave: msg("Block ads and trackers for faster, more private browsing."),
  syncthing: msg("Sync folders directly between your devices."),
  "open-webui": msg("Chat with models you run on your Mac."),
  presenton: msg("Make editable slide decks from a prompt."),
  zed: msg("A high-performance, open-source code editor."),
  musescore: msg("Free, open-source software for writing sheet music."),
  helio: msg("Open-source music sequencer with exotic scales."),
  audacity: msg("Edit and record multitrack audio offline."),
  kdenlive: msg("Free and open-source video editor."),
  firefox: msg("Browse privately in a separate Firefox profile."),
  chartdb: msg("Design database diagrams and export SQL locally."),
  mazanoke: msg("Shrink and convert images offline in your browser."),
  jan: msg("Chat with local AI models offline in a private profile."),
  emdash: msg("Run coding agents side by side in separate Git worktrees."),
  yogurt: msg("Record, transcribe and summarize calls locally on your Mac."),
  opensky: msg("Control apps on your Mac by voice or text with local AI."),
  invokeai: msg("Generate and inpaint images locally on a layered canvas."),
  cap: msg("Record your screen and edit walkthroughs locally on Mac."),
  gimp: msg("Free, open-source photo editor with layers and filters."),
  "material-maker": msg("Build 3D textures from connected blocks with live previews."),
  frescobaldi: msg("Write and preview LilyPond sheet music from plain text."),
  libreoffice: msg("Edit documents, spreadsheets and slides offline."),
  freecad: msg("Design parametric 3D parts, assemblies and drawings."),
  thunderbird: msg("Read email, calendars and feeds in an isolated profile."),
  zettlr: msg("Write Markdown notes, papers and books with citations."),
  mucommander: msg("Manage local and remote files in two side-by-side panes."),
  shotcut: msg("Simple video editor that opens almost any file."),
};

export const desktopPromoIds = Object.keys(desktopPitches);

const pitches: Readonly<Record<string, string | undefined>> = {
  ...desktopPitches,
  "mail-2": msg("Fully customizable email that syncs with Gmail."),
  "calendar-2": msg("Fully customizable calendar that syncs with Google Calendar."),
  "content-2": msg("Fully customizable docs that sync with Notion."),
  "slack-2": msg("Fully customizable team chat that connects to Slack."),
  "merge-2": msg("Fully customizable code review for your GitHub pull requests."),
  clips: msg("Record your screen and share a walkthrough."),
  design: msg("Build apps on an infinite canvas."),
  excalidraw: msg("Sketch diagrams on a whiteboard with a hand-drawn look."),
  t3: msg("Run coding agents side by side in one workspace."),
  hyperframes: msg("Preview motion graphics built with HTML."),
};

export function editorTagline(app: ArtcraftApp, resolve: MessageResolver) {
  return app.alternative
    ? resolve(msg`Open source ${{ product: app.alternative }} alternative`)
    : app.summary;
}

// Resolve with `useMessages()` so the copy follows the UI language.
export const featuredPitch = (id: string) => pitches[id];

// Shuffle the whole eligible pool before picking a shelf. Reusing the visit's seed
// preserves the cards and their order when the user returns from a detail page.
export function featuredStoreApps(available: readonly ArtcraftApp[] = editors, seed?: number) {
  const eligible = available.filter(
    (app) => canHighlight(app.id) && (canGet(app) || canImportEditor(app)) && canLaunch(app),
  );
  const order = seed === undefined ? eligible : shuffled(eligible, seed);
  const hero = mixCraft(
    featuredOrder(order.filter((app) => featureImage(app.id))).slice(0, featuredCount),
    (app) => app.id,
  );
  return {
    hero,
    recommendations: [...hero, ...featuredOrder(order.filter((app) => !hero.includes(app)))],
  };
}
