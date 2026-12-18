import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { source } from "./sourceClient";

export type NativeExternalAppId =
  | "zed"
  | "ghostty"
  | "zen"
  | "brave"
  | "lapce"
  | "codeedit"
  | "compositor"
  | "rustyfiles"
  | "musescore"
  | "helio"
  | "audacity"
  | "mixxx";

export interface NativeExternalModStatus {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly enabled: boolean;
}

export interface NativeExternalAppStatus {
  readonly id: NativeExternalAppId;
  readonly supported: boolean;
  readonly installed: boolean;
  readonly source: "managed" | "system" | null;
  readonly appPath: string | null;
  readonly version: string | null;
  readonly pinnedVersion: string;
  readonly verified: boolean;
  readonly teamId: string | null;
  readonly running: boolean;
  readonly profileDir: string;
  readonly editableWorkspace: string;
  readonly canRollbackEdit: boolean;
  readonly enabledMods: readonly string[];
  readonly mods: readonly NativeExternalModStatus[];
}

export interface NativeExternalModCopy {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
}

export interface NativeExternalListing {
  readonly id: NativeExternalAppId;
  readonly name: string;
  readonly version: string;
  readonly source: string;
  readonly website: string;
  readonly summary: string;
  readonly category: string;
  /** List only verified native integrations with a working Get path. */
  readonly storeEnabled: boolean;
  readonly mods: readonly NativeExternalModCopy[];
}

const largerControls = {
  id: "large-controls",
  name: msg("Larger controls"),
  summary: msg("Make text and controls 25% larger, or choose a size that suits you."),
};

const nativeExternalListings: readonly NativeExternalListing[] = [
  {
    id: "musescore",
    name: "MuseScore Studio",
    version: "4.7.8",
    source: "https://github.com/musescore/MuseScore",
    website: "https://musescore.org/",
    summary: msg(
      "Write sheet music, arrange full scores and audition parts on an Apple silicon Mac.",
    ),
    category: msg("Audio"),
    storeEnabled: true,
    mods: [
      {
        id: "new-score",
        name: msg("New score on launch"),
        summary: msg(
          "Open the new score wizard at startup. Recovering unfinished work comes first.",
        ),
      },
    ],
  },
  {
    id: "helio",
    name: "Helio",
    version: "3.18",
    source: "https://github.com/helio-fm/helio-sequencer",
    website: "https://helio.fm/",
    summary: msg(
      "Sketch melodies and arrange music in a piano roll sequencer on an Apple silicon Mac.",
    ),
    category: msg("Audio"),
    storeEnabled: true,
    mods: [
      {
        id: "custom-scale",
        name: msg("Custom scale"),
        summary: msg(
          "Add a blues scale you can edit. Use this if you haven’t added custom scales yet.",
        ),
      },
    ],
  },
  {
    id: "audacity",
    name: "Audacity",
    version: "4.0.2",
    source: "https://github.com/audacity/audacity",
    website: "https://www.audacityteam.org/",
    summary: msg("Edit multitrack audio offline in an isolated workspace on an Apple silicon Mac."),
    category: msg("Audio"),
    storeEnabled: true,
    mods: [
      {
        id: "new-project",
        name: msg("New project on launch"),
        summary: msg("Start with a blank project after first-time setup and any project recovery."),
      },
      largerControls,
    ],
  },
  {
    id: "mixxx",
    name: "Mixxx",
    version: "2.5.6",
    source: "https://github.com/mixxxdj/mixxx",
    website: "https://mixxx.org/",
    summary: msg(
      "Mix tracks in an isolated DJ library with dual decks and beat sync on Apple silicon.",
    ),
    category: msg("Audio"),
    storeEnabled: false,
    mods: [
      {
        id: "classic-meters",
        name: msg("Classic meters"),
        summary: msg("Show audio levels with the mixer’s classic VU meters."),
      },
      largerControls,
    ],
  },
  {
    id: "zen",
    name: "Zen Browser",
    version: "1.26b",
    source: "https://github.com/zen-browser/desktop",
    website: "https://zen-browser.app/",
    summary: msg("Browse in workspaces with vertical tabs and split views."),
    category: msg("Browser"),
    storeEnabled: true,
    mods: [
      {
        id: "agent-split-view",
        name: msg("Agent Split View"),
        summary: msg("Open Zen beside your full Agent Native chat window with one click."),
      },
      {
        id: "command-center",
        name: msg("Browser Command Center"),
        summary: msg(
          "Switch tabs, jump workspaces and run quick browser actions from one keyboard palette.",
        ),
      },
      {
        id: "ask-my-tabs",
        name: msg("Ask across tabs"),
        summary: msg("Choose pages and edit exactly what goes to your assistant."),
      },
      {
        id: "website-redesign",
        name: msg("Site reading styles"),
        summary: msg("Save a type size and contrast setting for one site."),
      },
      {
        id: "tab-cleanup",
        name: msg("Archive idle tabs"),
        summary: msg("Close duplicate and idle tabs in one pass and restore them later."),
      },
      {
        id: "little-browser",
        name: msg("Little Browser"),
        summary: msg(
          "Preview external links in a lightweight floating window and promote keepers to a full tab.",
        ),
      },
      {
        id: "smart-history",
        name: msg("Smart History"),
        summary: msg(
          "Search local browsing history by topic, site or date range without uploading data.",
        ),
      },
      {
        id: "snooze-tabs",
        name: msg("Snooze tabs"),
        summary: msg(
          "Send a research tab away until tomorrow morning and have it reopen in its workspace.",
        ),
      },
      {
        id: "link-scrolling",
        name: msg("Link scrolling"),
        summary: msg("Scroll two versions of a document together in split view."),
      },
      {
        id: "compact-sidebar",
        name: msg("Compact sidebar"),
        summary: msg("Hide the sidebar until you hover over it. Keep the address bar visible."),
      },
      {
        id: "right-sidebar",
        name: msg("Right-hand tabs"),
        summary: msg("Move the tab sidebar to the right edge of the window."),
      },
      {
        id: "dual-toolbar",
        name: msg("Separate address bar"),
        summary: msg("Give the full address its own toolbar above the page."),
      },
      {
        id: "arc-command-chrome",
        name: msg("Arc-style command bar"),
        summary: msg(
          "Float the address bar over a full-bleed page and tuck the sidebar away until you reach for it.",
        ),
      },
    ],
  },
  {
    id: "brave",
    name: "Brave Browser",
    version: "1.101.66",
    source: "https://github.com/brave/brave-browser",
    website: "https://brave.com/",
    summary: msg("Block trackers and ask Leo about the page you’re reading."),
    category: msg("Browser"),
    storeEnabled: true,
    mods: [
      {
        id: "command-center",
        name: msg("Browser Command Center"),
        summary: msg(
          "Switch tabs, run quick actions and open Agent Native workflows from one keyboard palette.",
        ),
      },
      {
        id: "ask-my-tabs",
        name: msg("Ask My Tabs"),
        summary: msg(
          "Choose open Brave tabs to compare or summarize in Agent Native after reviewing what is shared.",
        ),
      },
      {
        id: "vertical-tabs",
        name: msg("Vertical tabs"),
        summary: msg("Move tabs to the left and show a button to switch layouts."),
      },
      {
        id: "clean-toolbar",
        name: msg("Quiet toolbar and new tab"),
        summary: msg(
          "Hide promotional cards and the Rewards, Wallet, VPN and Leo shortcuts. Keep Shields visible.",
        ),
      },
      {
        id: "compact-chrome",
        name: msg("Compact tabs and bookmarks"),
        summary: msg("Use smaller horizontal tabs and keep bookmarks in view."),
      },
    ],
  },
  {
    id: "zed",
    name: "Zed",
    version: "1.33.0",
    source: "https://github.com/zed-industries/zed",
    website: "https://zed.dev/",
    summary: msg("Edit code in a native GPU-accelerated editor with an isolated profile."),
    category: msg("Developer tools"),
    storeEnabled: true,
    mods: [
      {
        id: "open-workspace",
        name: msg("Open workspace"),
        summary: msg(
          "Open a VS Code workspace file and watch every local project folder appear together in Zed.",
        ),
      },
      {
        id: "agent-tasks",
        name: msg("Assistant handoff & Git tasks"),
        summary: msg(
          "Adds selection/file assistant handoff and Git status tasks to Zed's task runner in its isolated profile.",
        ),
      },
      {
        id: "quiet-defaults",
        name: msg("Focused editor defaults"),
        summary: msg(
          "Turns off telemetry, hides the minimap and enables autosave, format on save and Git tab status in Zed's isolated profile.",
        ),
      },
      {
        id: "minimal-focus",
        name: msg("Minimal focus workspace"),
        summary: msg(
          "Hides the tab bar, breadcrumbs, scrollbars, gutter icons and extra panel buttons, and opens up text spacing in Zed's isolated profile.",
        ),
      },
    ],
  },
  {
    id: "ghostty",
    name: "Ghostty",
    version: "1.4.0",
    source: "https://github.com/ghostty-org/ghostty",
    website: "https://ghostty.org/",
    summary: msg("Run a fast native macOS terminal with an isolated Agent-Native config."),
    category: msg("Developer tools"),
    storeEnabled: true,
    mods: [
      {
        id: "fix-this-error",
        name: msg("Fix errors"),
        summary: msg("Select an error and press ⇧⌘I to ask Agent Native how to fix it."),
      },
      {
        id: "natural-language-terminal",
        name: msg("Suggest commands"),
        summary: msg(
          "Press ⌘I to describe what you want and ask Agent Native for a shell command.",
        ),
      },
      {
        id: "toggle-tabs",
        name: msg("Toggle tabs"),
        summary: msg(
          "Jump straight between logs and a shell even when six other tabs sit between them.",
        ),
      },
      {
        id: "assistant-handoff",
        name: msg("Assistant scrollback & screen handoff"),
        summary: msg(
          "Binds Cmd+Shift+A and Cmd+Option+A to export terminal output for an assistant with an isolated handoff helper.",
        ),
      },
      {
        id: "macos-comfort",
        name: msg("macOS comfort & quick terminal"),
        summary: msg(
          "Sets Option as Alt, copy-on-select, balanced padding, subtle opacity and the Ctrl+` drop-down terminal in Ghostty's isolated config.",
        ),
      },
    ],
  },
  {
    id: "lapce",
    name: "Lapce",
    version: "0.4.6",
    source: "https://github.com/lapce/lapce",
    website: "https://lap.dev/",
    summary: msg(
      "Write code with built-in Vim controls and language server support on Apple silicon Macs.",
    ),
    category: msg("Developer tools"),
    storeEnabled: true,
    mods: [
      {
        id: "focused-defaults",
        name: msg("Focused editor defaults"),
        summary: msg(
          "Enable autosave, format on save, colored bracket pairs and whitespace guides.",
        ),
      },
      {
        id: "modal-editing",
        name: msg("Vim controls"),
        summary: msg("Switch between normal and insert modes with Vim keybindings."),
      },
      {
        id: "minimal-chrome",
        name: msg("Quiet workspace"),
        summary: msg("Hide breadcrumbs, sticky headers and the open editors list."),
      },
    ],
  },
  {
    id: "codeedit",
    name: "CodeEdit",
    version: "0.3.6",
    source: "https://github.com/CodeEditApp/CodeEdit",
    website: "https://www.codeedit.app/",
    summary: msg(
      "Edit projects in a Swift editor on Apple silicon Macs. Other CodeEdit installs can share recent projects and some macOS preferences.",
    ),
    category: msg("Developer tools"),
    storeEnabled: true,
    mods: [
      {
        id: "focused-defaults",
        name: msg("Focused editor defaults"),
        summary: msg("Hide the minimap, dim inactive splits and show an 80-column guide."),
      },
      {
        id: "minimal-chrome",
        name: msg("Quiet workspace"),
        summary: msg("Hide the jump bar and use compact navigation with monochrome icons."),
      },
      {
        id: "terminal-comfort",
        name: msg("Option as Meta"),
        summary: msg("Use Option as Meta in the terminal and keep autosave on."),
      },
    ],
  },
  {
    id: "compositor",
    name: "Compositor",
    version: "1.9.5",
    source: "https://github.com/robbietilton/Compositor",
    website: "https://github.com/robbietilton/Compositor",
    summary: msg(
      "Edit images on a zoomable canvas. Requires an Apple silicon Mac with macOS 26 or later. Recent files can be shared across copies.",
    ),
    category: msg("Design"),
    storeEnabled: true,
    mods: [
      {
        id: "follow-system",
        name: msg("Match Mac appearance"),
        summary: msg("Switch the editor between light and dark with macOS."),
      },
      {
        id: "navigator",
        name: msg("Show Navigator"),
        summary: msg("Show a map of the canvas at 300% zoom or higher."),
      },
    ],
  },
  {
    id: "rustyfiles",
    name: "RustyFiles",
    version: "1.3.0",
    source: "https://github.com/gelenmedya/rustyfiles",
    website: "https://github.com/gelenmedya/rustyfiles",
    summary: msg(
      "Browse and organize files on an Apple silicon Mac with macOS 26 or later. This beta leaves nearby sharing and automatic organization off.",
    ),
    category: msg("Productivity"),
    storeEnabled: true,
    mods: [
      {
        id: "solid-surface",
        name: msg("Solid windows"),
        summary: msg("Use an opaque window background for better contrast."),
      },
      {
        id: "adaptive-layout",
        name: msg("Media folders as tiles"),
        summary: msg("Switch to tiles in folders that mostly contain photos or videos."),
      },
    ],
  },
];

const listingById = new Map<string, NativeExternalListing>(
  nativeExternalListings.map((entry) => [entry.id, entry]),
);

export const nativeExternalCatalog: readonly ArtcraftApp[] = nativeExternalListings.map(
  (entry) => ({
    id: entry.id,
    name: entry.name,
    get summary() {
      return m(entry.summary);
    },
    get category() {
      return m(entry.category);
    },
    url: "",
    source: entry.source,
  }),
);

export function isExternalNativeApp(app: { readonly id: string }): app is {
  readonly id: NativeExternalAppId;
} {
  return listingById.has(app.id);
}

export function nativeExternalListing(id: string): NativeExternalListing | undefined {
  return listingById.get(id);
}

export function isExternalNativeStoreEnabled(id: string): boolean {
  return listingById.get(id)?.storeEnabled === true;
}

async function request(
  action:
    | "nativeExternalStatus"
    | "nativeExternalInstall"
    | "nativeExternalSetMod"
    | "nativeExternalRollbackEdit",
  id: NativeExternalAppId,
  extra?: { readonly slug?: string; readonly enabled?: boolean },
): Promise<NativeExternalAppStatus> {
  const reply = await source({ action, id, ...extra });
  if (!reply.nativeExternal) throw new Error(`Missing status for ${id}.`);
  return reply.nativeExternal;
}

export const nativeExternalStatus = (id: NativeExternalAppId) =>
  request("nativeExternalStatus", id);
export const nativeExternalInstall = (id: NativeExternalAppId) =>
  request("nativeExternalInstall", id);
export const nativeExternalSetMod = (id: NativeExternalAppId, modId: string, enabled: boolean) =>
  request("nativeExternalSetMod", id, { slug: modId, enabled });
export const nativeExternalRollbackEdit = (id: NativeExternalAppId) =>
  request("nativeExternalRollbackEdit", id);

export async function nativeExternalPrepareEdit(id: NativeExternalAppId): Promise<{
  readonly status: NativeExternalAppStatus;
  readonly workspace: string;
  readonly prompt: string;
}> {
  const reply = await source({ action: "nativeExternalPrepareEdit", id });
  if (!reply.nativeExternal || !reply.workspace || !reply.prompt) {
    throw new Error(`Could not open ${id} profile customization.`);
  }
  return {
    status: reply.nativeExternal,
    workspace: reply.workspace,
    prompt: reply.prompt,
  };
}
