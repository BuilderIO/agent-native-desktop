import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";

const DEVELOPER_TOOL_IDS = ["chrome-devtools", "storybook"] as const;
type DeveloperToolId = (typeof DEVELOPER_TOOL_IDS)[number];

export function isDeveloperToolApp(id: string): id is DeveloperToolId {
  return id === "chrome-devtools" || id === "storybook";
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

export {
  hasLocalWebListings,
  immichModListings,
  localWebModListings,
  staticEditorListings,
} from "@t3tools/shared/storeModListings";
