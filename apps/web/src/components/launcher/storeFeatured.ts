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
  "mail-2": msg("Read and reply from your existing Gmail inbox."),
  "calendar-2": msg("Sync with your existing Google Calendar."),
  "content-2": msg("Sync pages from your Notion workspace."),
  "slack-2": msg("Connect your team’s Slack workspace."),
  "merge-2": msg("Review pull requests from your GitHub repos."),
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
