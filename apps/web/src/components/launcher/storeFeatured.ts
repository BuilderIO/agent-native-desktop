import { weightedShuffle } from "@agent-native/shell/storeShuffle";
import { featuredWeight } from "./storeCollections";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import type { MessageResolver } from "~/i18n/messages";
import { featureImage } from "./StoreArt";
import { msg } from "gt-react";

import { canGet, canImportEditor, canLaunch, editors } from "./library";

import { canHighlight, mixCraft } from "./storeMix";

export const featuredCount = 8;
const starterIds = ["excalidraw", "photocraft", "hyperframes", "figcraft", "code-server"];

const desktopPitches = {
  memos: msg("Capture an idea now. Find it later by tag."),
  comfyui: msg("Build an image workflow one node at a time."),
  zen: msg("A Firefox-based browser with workspaces and split views."),
  openpencil: msg("Design screens and .fig files on a local canvas."),
  univer: msg("Edit spreadsheets built on an open-source engine."),
  "code-server": msg("Open-source VS Code you can customize without limits."),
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
  const byId = new Map(eligible.map((app) => [app.id, app]));
  const starters = starterIds.flatMap((id) => byId.get(id) ?? []);
  const ranked =
    seed === undefined
      ? [...starters, ...eligible.filter((app) => !starterIds.includes(app.id))]
      : weightedShuffle(eligible, seed, featuredWeight);
  const illustrated = mixCraft(
    ranked.filter((app) => featureImage(app.id)),
    (app) => app.id,
  );
  const hero = illustrated.slice(0, featuredCount);
  return {
    hero,
    recommendations: [...hero, ...ranked.filter((app) => !hero.includes(app))],
  };
}
