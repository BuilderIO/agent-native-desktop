import { msg } from "gt-react";

// What the Store features when nothing is installed or in the workspace yet.
export const emptyDiscoverIds = [
  "excalidraw",
  "t3",
  "agent-native-git",
  "photocraft",
  "hyperframes",
  "figcraft",
] as const;

const pitches: Readonly<Record<string, string | undefined>> = {
  "mail-2": msg("Catch up on conversations and follow up on replies."),
  "calendar-2": msg("Plan your week and find time to meet."),
  "content-2": msg("Write notes and build a team wiki."),
  excalidraw: msg("Sketch a diagram and share it with your team."),
  t3: msg("Run coding agents side by side in one workspace."),
  "agent-native-git": msg("Ask an agent about any diff line, then review only what changed."),
  photocraft: msg("Retouch photos and edit layered PSD files."),
  hyperframes: msg("Preview motion graphics built with HTML."),
  figcraft: msg("Design screens with reusable components."),
};

// Resolve with `useMessages()` so the copy follows the UI language.
export const featuredPitch = (id: string) => pitches[id];
