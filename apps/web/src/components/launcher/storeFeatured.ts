import { msg } from "gt-react";

import { canGet, canImportEditor, canLaunch, editors } from "./library";

export const emptyDiscoverIds = ["excalidraw", "photocraft", "hyperframes", "figcraft"] as const;

const desktopPitches = {
  memos: msg("Capture an idea now. Find it later by tag."),
  comfyui: msg("Build an image workflow one node at a time."),
  zen: msg("Compare two pages side by side."),
  openpencil: msg("Design screens and .fig files on a local canvas."),
  univer: msg("Turn a range of cells into a formula."),
  "code-server": msg("Edit code and run a terminal in one tab."),
  openslide: msg("Build React slide decks with your coding agent."),
  openclaw: msg("Follow your agent from prompt to tool call."),
  ghostty: msg("Split your terminal into panes."),
  opendesign: msg("Pin design feedback right on a prototype."),
  brave: msg("Read the page without the ads."),
  syncthing: msg("Sync folders directly between your devices."),
  "open-webui": msg("Chat with models you run on your Mac."),
  presenton: msg("Shape a slide deck one page at a time."),
  zed: msg("Edit several files in a single view."),
  musescore: msg("Start a new score and pick your instruments at launch."),
  helio: msg("Sketch melodies with Studio Blues in your scale picker."),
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
  excalidraw: msg("Sketch a diagram and share it with your team."),
  t3: msg("Run coding agents side by side in one workspace."),
  photocraft: msg("Retouch photos and edit layered PSD files."),
  hyperframes: msg("Preview motion graphics built with HTML."),
  figcraft: msg("Design screens with reusable components."),
};

// Resolve with `useMessages()` so the copy follows the UI language.
export const featuredPitch = (id: string) => pitches[id];

const PREVIEW_COUNT = 4;

// The Store's own picks, limited to what Get can install on this device.
export function featuredStoreApps() {
  return emptyDiscoverIds
    .flatMap((id) => editors.find((app) => app.id === id) ?? [])
    .filter((app) => (canGet(app) || canImportEditor(app)) && canLaunch(app))
    .slice(0, PREVIEW_COUNT);
}
