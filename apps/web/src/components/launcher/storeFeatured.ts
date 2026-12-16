import { msg } from "gt-react";

import { canGet, canImportEditor, canLaunch, editors } from "./library";

// What the Store features when nothing is installed or in the workspace yet.
export const emptyDiscoverIds = [
  "excalidraw",
  "t3",
  "photocraft",
  "hyperframes",
  "figcraft",
] as const;

const pitches: Readonly<Record<string, string | undefined>> = {
  "mail-2": msg("Fully customizable email that syncs with Gmail."),
  "calendar-2": msg("Fully customizable calendar that syncs with Google Calendar."),
  "content-2": msg("Fully customizable docs that sync with Notion."),
  "slack-2": msg("Fully customizable team chat that connects to Slack."),
  "merge-2": msg("Fully customizable code review for your GitHub pull requests."),
  clips: msg("Record your screen and share a walkthrough."),
  design: msg("Turn an idea into an interactive prototype."),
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
