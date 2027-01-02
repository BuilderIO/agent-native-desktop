import compositor from "../../../../../agent-native/upstream/mods/compositor/source.json";
import { bloodBrowser } from "@t3tools/shared/bloodBrowserRelease";
import {
  bloodBrowserLayouts,
  handyToolListings,
  nativeToolListings,
} from "@t3tools/shared/storeModListings";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { source } from "./sourceClient";

export type NativeExternalAppId =
  | typeof bloodBrowser.id
  | "zed"
  | "rscode"
  | "ghostty"
  | "zen"
  | "brave"
  | "lapce"
  | "codeedit"
  | "drawio"
  | "compositor"
  | "bruno"
  | "rustyfiles"
  | "musescore"
  | "helio"
  | "handy"
  | "hex"
  | "meetily"
  | "openwhispr"
  | "anarlog"
  | "audacity"
  | "kdenlive"
  | "shotcut"
  | "mixxx"
  | "firefox"
  | "jan"
  | "emdash"
  | "yogurt"
  | "opensky"
  | "invokeai"
  | "cap"
  | "gimp"
  | "inkscape"
  | "material-maker"
  | "frescobaldi"
  | "libreoffice"
  | "freecad"
  | "thunderbird"
  | "zettlr"
  | "mucommander";

export interface NativeExternalModStatus {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly enabled: boolean;
  readonly unavailable?: string | undefined;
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
  readonly hasProfileChanges?: boolean;
  readonly earlierLibrary?: boolean;
  readonly handyNeedsAccessibility?: boolean;
  readonly profileEditId?: string;
  readonly restoredEditId?: string;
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
  readonly alternative?: string;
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
    id: bloodBrowser.id,
    name: bloodBrowser.name,
    version: bloodBrowser.version,
    source: bloodBrowser.source,
    website: bloodBrowser.securityUrl,
    summary: msg("Testing only. Render sample pages offline with Blood."),
    category: msg("Browser"),
    storeEnabled: false,
    mods: bloodBrowserLayouts,
  },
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
        id: "find-parallels",
        name: msg("Find parallels"),
        summary: msg(
          "Step through parallel 5ths and octaves between two parts using native selection.",
        ),
      },
      {
        id: "check-page-turns",
        name: msg("Check page turns"),
        summary: msg("Jump to part page breaks with too little rest to turn the page."),
      },
    ],
  },
  {
    id: "hex",
    name: "Hex",
    version: "3.9.1",
    source: "https://github.com/anomalyco/hex",
    website: "https://anoma.ly/hex",
    summary: msg("Offline dictation · Apple silicon, macOS 15+"),
    category: msg("Audio"),
    storeEnabled: true,
    mods: nativeToolListings.filter((mod) => mod.appId === "hex"),
  },
  {
    id: "meetily",
    name: "Meetily Community",
    version: "0.5.1",
    source: "https://github.com/Zackriya-Solutions/meetily",
    website: "https://meetily.ai/",
    summary: msg("Local transcripts · Apple silicon"),
    category: msg("Audio"),
    storeEnabled: true,
    mods: nativeToolListings.filter((mod) => mod.appId === "meetily"),
  },
  {
    id: "anarlog",
    name: "Anarlog",
    version: "2.0.23",
    source: "https://github.com/fastrepl/anarlog",
    website: "https://anarlog.so/",
    summary: msg(
      "Apple Speech transcription on macOS 26+. Summaries need Apple Intelligence on this Mac.",
    ),
    category: msg("Audio"),
    storeEnabled: true,
    mods: nativeToolListings.filter((mod) => mod.appId === "anarlog"),
  },
  {
    id: "openwhispr",
    name: "OpenWhispr",
    version: "1.12.8",
    source: "https://github.com/OpenWhispr/openwhispr",
    website: "https://openwhispr.com/",
    summary: msg("Dictate or transcribe audio files locally on an Apple silicon Mac."),
    category: msg("Audio"),
    storeEnabled: true,
    mods: nativeToolListings.filter((mod) => mod.appId === "openwhispr"),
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
      {
        id: "arpeggio-patterns",
        name: msg("Arpeggio patterns"),
        summary: msg("Try five arpeggio patterns on selected chords."),
      },
    ],
  },
  {
    id: "kdenlive",
    name: "Kdenlive",
    version: "26.12",
    source: "https://invent.kde.org/multimedia/kdenlive",
    website: "https://kdenlive.org/",
    summary: msg("Edit video on a multitrack timeline on an Apple silicon Mac."),
    category: msg("Video"),
    storeEnabled: true,
    mods: [
      {
        id: "cut-pauses",
        name: msg("Cut the pauses"),
        summary: msg("Make a tighter copy of your timeline with the silent gaps removed."),
      },
      {
        id: "vertical-copy",
        name: msg("Make a vertical copy"),
        summary: msg("Turn a wide project into a 9:16 copy you can still adjust clip by clip."),
      },
    ],
  },
  {
    id: "shotcut",
    name: "Shotcut",
    version: "26.11.15",
    source: "https://github.com/mltframework/shotcut",
    website: "https://www.shotcut.org/",
    summary: msg("Cut and mix video on a simple timeline on an Apple silicon Mac."),
    category: msg("Video"),
    storeEnabled: true,
    mods: [
      {
        id: "cut-pauses",
        name: msg("Cut the pauses"),
        summary: msg("Make a tighter copy of your timeline with the silent gaps removed."),
      },
      {
        id: "vertical-copy",
        name: msg("Make a vertical copy"),
        summary: msg("Turn a wide project into a 9:16 copy you can still adjust clip by clip."),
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
        id: "detect-plosives",
        name: msg("Detect plosives"),
        summary: msg("Label the pops and thumps in a voice recording so you can fix each one."),
      },
      {
        id: "tame-sibilance",
        name: msg("Tame sibilance"),
        summary: msg("Soften harsh S and SH sounds in a voice recording."),
      },
    ],
  },
  {
    id: "handy",
    name: "Handy",
    version: "0.10.3",
    source: "https://github.com/cjpais/Handy",
    website: "https://handy.computer/",
    summary: msg("Dictate into any text field with speech recognition on your Mac."),
    category: msg("Audio"),
    storeEnabled: true,
    mods: handyToolListings,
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
    summary: msg("A Firefox-based browser with workspaces and split views."),
    category: msg("Browser"),
    storeEnabled: true,
    mods: [
      {
        id: "agent-split-view",
        name: msg("Agent Split View"),
        summary: msg("Open Zen beside your full Agent Native chat window with one click."),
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
        id: "smart-history",
        name: msg("Find a past visit"),
        summary: msg("Search a site within a date range from your keyboard."),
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
    summary: msg("Block ads and trackers for faster, more private browsing."),
    category: msg("Browser"),
    storeEnabled: true,
    mods: [
      {
        id: "ask-my-tabs",
        name: msg("Compare selected tabs"),
        summary: msg("Check the sources and wording before sharing a question."),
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
    summary: msg("Edit code in a high-performance editor with an isolated profile."),
    category: msg("Developer tools"),
    storeEnabled: true,
    mods: [
      {
        id: "cursor-mode",
        name: msg("Cursor mode"),
        summary: msg(
          "Style Zed in matte Cursor Dark Midnight and Light with VS Code and Cursor keybindings.",
        ),
      },
      {
        id: "compare-syntax",
        name: msg("Compare syntax"),
        summary: msg("See the one expression that changed inside a file full of formatting edits."),
      },
      {
        id: "open-workspace",
        name: msg("Open workspace"),
        summary: msg(
          "Open a VS Code workspace file and watch every local project folder appear together in Zed.",
        ),
      },
      {
        id: "agent-tasks",
        name: msg("Ask from Zed"),
        summary: msg(
          "Save selected code with its file name and line number from Zed’s task runner.",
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
    id: "rscode",
    name: "RSCode",
    version: "1.151.0.6",
    source: "https://github.com/rokartur/rscode",
    website: "https://rscode.app/",
    summary: msg(
      "Visual Studio Code, rebuilt in Rust, with your VS Code settings, shortcuts and extensions.",
    ),
    category: msg("Developer tools"),
    storeEnabled: true,
    mods: [
      {
        id: "pr-map",
        name: msg("Pull Request Map"),
        summary: msg(
          "See every changed file as a treemap tile grouped by folder and zoom straight into its diff.",
        ),
      },
      {
        id: "peel-stack",
        name: msg("Peel the Stack"),
        summary: msg(
          "Read a stack of commits or branches as one diff, then peel out any layer by itself.",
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
    summary: msg("A fast, GPU-accelerated terminal with a native interface."),
    category: msg("Developer tools"),
    storeEnabled: true,
    mods: [
      {
        id: "fix-this-error",
        name: msg("Fix errors"),
        summary: msg(
          "Select an error and press ⇧⌘I to open a floating fix overlay powered by your connected AI.",
        ),
      },
      {
        id: "natural-language-terminal",
        name: msg("Suggest commands"),
        summary: msg(
          "Press ⌘I to describe what you want in a floating overlay and insert a shell command.",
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
      ...nativeToolListings.filter((mod) => mod.appId === "lapce"),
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
      ...nativeToolListings.filter((mod) => mod.appId === "codeedit"),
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
    id: "drawio",
    name: "draw.io Desktop",
    version: "32.8.8",
    source: "https://github.com/jgraph/drawio-desktop",
    website: "https://www.drawio.com/",
    summary: msg("Draw flowcharts offline and import Visio (.vsdx) files on an Apple silicon Mac."),
    category: msg("Design"),
    storeEnabled: true,
    mods: nativeToolListings.filter((mod) => mod.appId === "drawio"),
  },
  {
    id: "compositor",
    name: "Compositor",
    version: compositor.upstream.macosArm64Dmg.shortVersion,
    source: "https://github.com/robbietilton/Compositor",
    website: "https://github.com/robbietilton/Compositor",
    summary: msg(
      "Edit images on a zoomable canvas. Requires an Apple silicon Mac with macOS 26 or later. Recent files can be shared across copies.",
    ),
    category: msg("Design"),
    storeEnabled: true,
    mods: [
      ...nativeToolListings.filter((mod) => mod.appId === "compositor"),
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
    id: "bruno",
    name: "Bruno",
    version: "4.4.0",
    source: "https://github.com/usebruno/bruno",
    website: "https://www.usebruno.com/",
    summary: msg("Test APIs and keep collections in local files alongside your code."),
    category: msg("Developer tools"),
    storeEnabled: true,
    mods: nativeToolListings.filter((mod) => mod.appId === "bruno"),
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
      ...nativeToolListings.filter((mod) => mod.appId === "rustyfiles"),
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
  {
    id: "firefox",
    name: "Firefox",
    version: "162.0.2",
    source: "https://github.com/mozilla-firefox/firefox",
    website: "https://www.firefox.com/en-US/",
    summary: msg("Browse the web privately in a separate Firefox profile."),
    alternative: "Google Chrome",
    category: msg("Browser"),
    storeEnabled: true,
    mods: [],
  },
  {
    id: "jan",
    name: "Jan",
    version: "0.8.8",
    source: "https://github.com/janhq/jan",
    website: "https://jan.ai/",
    summary: msg("Chat with local AI models offline in a separate Jan profile."),
    alternative: "ChatGPT",
    category: msg("AI chat"),
    storeEnabled: true,
    mods: [],
  },
  {
    id: "emdash",
    name: "Emdash",
    version: "1.2.29",
    source: "https://github.com/generalaction/emdash",
    website: "https://emdash.com/",
    summary: msg("Run coding agents in isolated Git worktrees on an Apple silicon Mac."),
    alternative: "Conductor",
    category: msg("Developer tools"),
    storeEnabled: true,
    mods: [],
  },
  {
    id: "yogurt",
    name: "Yogurt",
    version: "0.3.127",
    source: "https://github.com/FrigadeHQ/yogurt",
    website: "https://yogurt.so/",
    summary: msg("Record, transcribe and summarize meetings locally on Apple silicon."),
    alternative: "Granola",
    category: msg("Audio"),
    storeEnabled: true,
    mods: [],
  },
  {
    id: "opensky",
    name: "Opensky",
    version: "0.9.19",
    source: "https://github.com/saadkamal/opensky",
    website: "https://github.com/saadkamal/opensky",
    summary: msg("Control your Mac by voice or text with local or cloud AI models."),
    alternative: "OpenAI Skydive",
    category: msg("Productivity"),
    storeEnabled: true,
    mods: [],
  },
  {
    id: "invokeai",
    name: "InvokeAI",
    version: "1.9.0-post.1",
    source: "https://github.com/invoke-ai/InvokeAI",
    website: "https://invoke.ai/",
    summary: msg("Generate and edit images locally on a layered canvas on Apple silicon."),
    alternative: "Midjourney",
    category: msg("Design"),
    storeEnabled: true,
    mods: [],
  },
  {
    id: "cap",
    name: "Cap",
    version: "0.7.1",
    source: "https://github.com/CapSoftware/Cap",
    website: "https://cap.so/",
    summary: msg("Record and edit screen walkthroughs locally on an Apple silicon Mac."),
    alternative: "Loom",
    category: msg("Video"),
    storeEnabled: true,
    mods: [],
  },
  {
    id: "gimp",
    name: "GIMP",
    version: "3.2.8",
    source: "https://gitlab.gnome.org/GNOME/gimp",
    website: "https://www.gimp.org/",
    summary: msg("Retouch photos, paint with layers and build custom filters on your Mac."),
    category: msg("Photography"),
    storeEnabled: true,
    mods: [],
  },
  {
    id: "inkscape",
    name: "Inkscape",
    version: "1.4.4",
    source: "https://gitlab.com/inkscape/inkscape",
    website: "https://inkscape.org/",
    summary: msg("Draw logos, icons and multipage SVG illustrations on your Mac."),
    category: msg("Design"),
    storeEnabled: true,
    mods: [],
  },
  {
    id: "material-maker",
    name: "Material Maker",
    version: "1.8",
    source: "https://github.com/RodZill4/material-maker",
    website: "https://www.materialmaker.org/",
    summary: msg("Build procedural textures and 3D materials from connected blocks."),
    category: msg("3D"),
    storeEnabled: true,
    mods: [],
  },
  {
    id: "frescobaldi",
    name: "Frescobaldi",
    version: "4.0.8",
    source: "https://github.com/frescobaldi/frescobaldi",
    website: "https://frescobaldi.org/",
    summary: msg("Write and preview LilyPond sheet music from plain text on your Mac."),
    category: msg("Audio"),
    storeEnabled: true,
    mods: [],
  },
  {
    id: "libreoffice",
    name: "LibreOffice",
    version: "26.8.4",
    source: "https://git.libreoffice.org/core",
    website: "https://www.libreoffice.org/",
    summary: msg("Edit spreadsheets, documents and presentations locally on an Apple silicon Mac."),
    category: msg("Documents"),
    alternative: "Microsoft Office",
    storeEnabled: true,
    mods: [],
  },
  {
    id: "freecad",
    name: "FreeCAD",
    version: "26.3.0",
    source: "https://github.com/FreeCAD/FreeCAD",
    website: "https://www.freecad.org/",
    summary: msg(
      "Design parametric 3D mechanical parts, assemblies and technical drawings on an Apple silicon Mac.",
    ),
    category: msg("Design"),
    alternative: "SOLIDWORKS",
    storeEnabled: true,
    mods: [],
  },
  {
    id: "thunderbird",
    name: "Thunderbird",
    version: "162.0",
    source: "https://github.com/thunderbird/thunderbird-desktop",
    website: "https://www.thunderbird.net/",
    summary: msg("Manage email, calendars, contacts and feeds in an isolated profile on your Mac."),
    category: msg("Communication"),
    alternative: "Gmail and Outlook",
    storeEnabled: true,
    mods: [],
  },
  {
    id: "zettlr",
    name: "Zettlr",
    version: "4.11.1",
    source: "https://github.com/Zettlr/Zettlr",
    website: "https://www.zettlr.com/",
    summary: msg(
      "Write Markdown notes, papers and long-form drafts with citations on an Apple silicon Mac.",
    ),
    category: msg("Documents"),
    alternative: "Typora",
    storeEnabled: true,
    mods: [],
  },
  {
    id: "mucommander",
    name: "muCommander",
    version: "1.6.2",
    source: "https://github.com/mucommander/mucommander",
    website: "https://www.mucommander.com/",
    summary: msg(
      "Browse, compare and copy files across local folders, archives and servers in two panes.",
    ),
    category: msg("Productivity"),
    alternative: "Finder",
    storeEnabled: true,
    mods: [],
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
    ...(entry.alternative ? { alternative: entry.alternative } : {}),
    get category() {
      return m(entry.category);
    },
    ...(entry.alternative ? { alternative: entry.alternative } : {}),
    url: "",
    source: entry.source,
  }),
);

export const nativeAccessibility = {
  granted: async () =>
    (await window.desktopBridge?.getComputerUsePermissions())?.accessibility === true,
  request: async () => window.desktopBridge?.requestComputerUsePermission("accessibility"),
};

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
    | "nativeExternalInstall"
    | "nativeExternalStatus"
    | "nativeExternalSetMod"
    | "nativeExternalRollbackEdit",
  id: NativeExternalAppId,
  extra?: {
    readonly consented?: boolean;
    readonly slug?: string;
    readonly enabled?: boolean;
    readonly profileEditId?: string;
  },
): Promise<NativeExternalAppStatus> {
  const reply = await source({ action, id, ...extra });
  if (reply.nativeExternal?.id !== id) throw new Error(`Missing status for ${id}.`);
  return reply.nativeExternal;
}

export const updateCompositor = () =>
  request("nativeExternalInstall", "compositor", { consented: true });

export const nativeExternalStatus = (id: NativeExternalAppId) =>
  request("nativeExternalStatus", id);
/** Saves `snippets` when given, turns live snippets on or off when `on` is given, and reads both. */
export async function nativeExternalHandySnippets(change?: {
  snippets?: readonly { phrase: string; value: string }[];
  on?: boolean;
}) {
  const reply = await source({
    action: "nativeExternalHandySnippets",
    id: "handy",
    ...(change?.snippets ? { snippets: change.snippets } : {}),
    ...(change?.on === undefined ? {} : { enabled: change.on }),
  });
  if (!reply.liveSnippets) throw new Error("Missing live snippet state.");
  return reply.liveSnippets;
}

export async function nativeExternalSetMod(
  id: NativeExternalAppId,
  modId: string,
  enabled: boolean,
) {
  return request("nativeExternalSetMod", id, { slug: modId, enabled });
}
export const nativeExternalRollbackEdit = (id: NativeExternalAppId, profileEditId?: string) =>
  request("nativeExternalRollbackEdit", id, profileEditId ? { profileEditId } : {});

export async function nativeExternalPrepareEdit(id: NativeExternalAppId): Promise<{
  readonly status: NativeExternalAppStatus;
  readonly workspace: string;
  readonly prompt: string;
}> {
  const reply = await source({ action: "nativeExternalPrepareEdit", id });
  if (reply.nativeExternal?.id !== id || !reply.workspace || !reply.prompt) {
    throw new Error(`Could not open ${id} profile customization.`);
  }
  return {
    status: reply.nativeExternal,
    workspace: reply.workspace,
    prompt: reply.prompt,
  };
}

/** Zen add-on mods cannot load in Zen without changing its signed bundle or signing checks. */
const unavailableZenMods: ReadonlySet<string> = new Set([
  "agent-split-view",
  "ask-my-tabs",
  "website-redesign",
  "tab-cleanup",
  "smart-history",
  "snooze-tabs",
  "link-scrolling",
]);

export function isUnavailableZenMod(appId: string, modId: string): boolean {
  return appId === "zen" && unavailableZenMods.has(modId);
}

/** Offers withheld from Store discovery. Installed users keep management, undo and support. */
const retiredNativeMods: ReadonlyMap<NativeExternalAppId, ReadonlySet<string>> = new Map([
  ["brave", new Set(["clean-toolbar", "compact-chrome", "vertical-tabs"])],
  ["codeedit", new Set(["focused-defaults", "minimal-chrome", "terminal-comfort"])],
  ["compositor", new Set(["follow-system", "navigator"])],
  ["ghostty", new Set(["macos-comfort"])],
  ["lapce", new Set(["focused-defaults", "minimal-chrome", "modal-editing"])],
  ["rustyfiles", new Set(["adaptive-layout", "solid-surface"])],
  ["zed", new Set(["minimal-focus", "quiet-defaults"])],
  [
    "zen",
    new Set([
      ...unavailableZenMods,
      "arc-command-chrome",
      "compact-sidebar",
      "dual-toolbar",
      "right-sidebar",
    ]),
  ],
]);

export function isRetiredNativeMod(appId: string, modId: string): boolean {
  return (
    (retiredNativeMods as ReadonlyMap<string, ReadonlySet<string>>).get(appId)?.has(modId) === true
  );
}

/** Mods a new user can find and Get. Use `nativeExternalListing` to manage what is installed. */
export function nativeExternalDiscoveryMods(id: string): readonly NativeExternalModCopy[] {
  if (!isExternalNativeStoreEnabled(id)) return [];
  return (listingById.get(id)?.mods ?? []).filter((mod) => !isRetiredNativeMod(id, mod.id));
}
