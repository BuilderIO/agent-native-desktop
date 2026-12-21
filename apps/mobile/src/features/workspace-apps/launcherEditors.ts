import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { msg } from "gt-react-native";
import { m } from "../../i18n/messages";
import { DESKTOP_ORIGIN_ALLOWLIST } from "@agent-native/shell/appProfile";
import { artcraftCatalog, type ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import type { Preferences } from "../../persistence/mobile-preferences";

export type LauncherApps = NonNullable<Preferences["launcherApps"]>;
export type EditorMode = LauncherApps[string];

export function editorUrl(
  { id, url, web }: Pick<ArtcraftApp, "id" | "url" | "web">,
  webBase: string | undefined,
): string {
  // A remote ZIP is not a launch URL. Each hosted package gets a separate origin.
  if (!url) {
    if (!web || !webBase?.startsWith("https://{id}.") || !webBase.includes("{version}")) return "";
    url = webBase.replace("{id}", id).replace("{version}", web.version);
  }
  try {
    const target = new URL(url);
    if (
      target.protocol !== "https:" ||
      target.username ||
      target.password ||
      DESKTOP_ORIGIN_ALLOWLIST.origins.includes(target.origin) ||
      /(^|\.)agent-?native\.com\.?$/.test(target.hostname)
    )
      return "";
    return target.href;
  } catch {
    return "";
  }
}

// A public URL or hosted desktop package does not establish touch support.
export const t3Web = {
  id: "t3",
  name: T3_APP_NAME,
  url: "https://app.t3.codes/",
  icon: "code",
  category: "Developer tools",
} as const;

export const editors = [
  {
    id: "excalidraw",
    name: "Excalidraw",
    category: "Whiteboard",
    icon: "hexagon",
    url: "https://excalidraw.com/",
  },
  {
    id: "jspaint",
    name: "JS Paint",
    category: "Drawing",
    icon: "palette",
    url: "https://jspaint.app/",
  },
]
  .map((app) => ({ ...app, url: editorUrl(app, process.env.EXPO_PUBLIC_LAUNCHER_WEB_BASE) }))
  .filter((app) => app.url);

// Public sites are Store choices. A paired Mac can supply a saved edition with
// the same id, but a Store entry alone never places an app on Home.
export const webApps = [
  t3Web,
  {
    id: "posthog",
    name: "PostHog",
    category: "Analytics",
    preferMac: true,
    icon: "posthog",
    url: "https://us.posthog.com/",
  },
  ...editors,
];

export function updateEditor(
  apps: LauncherApps | undefined,
  id: string,
  mode: EditorMode | null,
): LauncherApps {
  const next = { ...apps };
  if (mode === null) delete next[id];
  else next[id] = mode;
  return next;
}

const touchIds = new Set(editors.map(({ id }) => id));

/** Shared catalog entries with no mobile launch URL. They are listed for discovery only. */
const desktopTools: readonly {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly summary: string;
  readonly source: string;
  readonly aliases?: readonly string[];
}[] = [
  {
    id: "t3",
    name: T3_APP_NAME,
    category: "Developer tools",
    get summary() {
      return m(msg("Customize the code editor and agent workspace."));
    },
    source: "https://github.com/pingdotgg/t3code",
  },
  {
    id: "zed",
    name: "Zed",
    category: "Developer tools",
    get summary() {
      return m(msg("Edit code in a native GPU-accelerated editor with an isolated profile."));
    },
    source: "https://github.com/zed-industries/zed",
  },
  {
    id: "ghostty",
    name: "Ghostty",
    category: "Developer tools",
    get summary() {
      return m(msg("Run a fast native macOS terminal with an isolated Agent-Native config."));
    },
    source: "https://github.com/ghostty-org/ghostty",
  },
  {
    id: "appflowy",
    name: "AppFlowy",
    category: "Documents",
    get summary() {
      return m(msg("Write and organize notes and docs on this Mac."));
    },
    source: "https://github.com/AppFlowy-IO/AppFlowy",
  },
  {
    id: "dbeaver",
    name: "DBeaver",
    category: "Developer tools",
    get summary() {
      return m(msg("Browse and query databases."));
    },
    source: "https://github.com/dbeaver/dbeaver",
  },
  {
    id: "hyperframes",
    name: "HyperFrames",
    category: "Video",
    get summary() {
      return m(msg("Edit video on a timeline and play it back on your device."));
    },
    source: "https://github.com/heygen-com/hyperframes",
  },
  {
    id: "opendaw",
    name: "openDAW",
    category: "Music",
    get summary() {
      return m(
        msg(
          "Compose, sequence and mix music in a free open-source multitrack digital audio workstation.",
        ),
      );
    },
    source: "https://github.com/andremichelle/openDAW",
    aliases: ["DAW", "Ableton", "Ableton Live", "Logic Pro", "GarageBand"],
  },
  {
    id: "musescore",
    name: "MuseScore Studio",
    category: "Audio",
    get summary() {
      return m(
        msg("Write sheet music, arrange full scores and audition parts on an Apple silicon Mac."),
      );
    },
    source: "https://github.com/musescore/MuseScore",
    aliases: ["Sibelius", "Finale", "Dorico", "sheet music", "notation"],
  },
  {
    id: "helio",
    name: "Helio",
    category: "Audio",
    get summary() {
      return m(
        msg("Sketch melodies and arrange music in a piano roll sequencer on an Apple silicon Mac."),
      );
    },
    source: "https://github.com/helio-fm/helio-sequencer",
    aliases: ["FL Studio", "piano roll", "MIDI sequencer"],
  },
  {
    id: "audacity",
    name: "Audacity",
    category: "Audio",
    get summary() {
      return m(
        msg("Edit multitrack audio offline in an isolated workspace on an Apple silicon Mac."),
      );
    },
    source: "https://github.com/audacity/audacity",
    aliases: ["Adobe Audition", "GarageBand", "audio editor", "podcast"],
  },
  {
    id: "plannotator",
    name: "Plannotator",
    category: "Developer tools",
    get summary() {
      return m(msg("Review and annotate a local Markdown plan."));
    },
    source: "https://github.com/backnotprop/plannotator",
  },
  {
    id: "opencode",
    name: "OpenCode",
    category: "Developer tools",
    get summary() {
      return m(msg("Connect your own AI provider and let OpenCode work on a local project."));
    },
    source: "https://github.com/anomalyco/opencode",
  },
  {
    id: "memos",
    name: "Memos",
    category: "Productivity",
    get summary() {
      return m(msg("Capture quick notes and thoughts in a private notebook on this Mac."));
    },
    source: "https://github.com/usememos/memos",
  },
  {
    id: "code-server",
    name: "VS Code (OSS)",
    category: "Developer tools",
    get summary() {
      return m(
        msg(
          "Open-source VS Code editor powered by code-server, with a built-in terminal, Git and Open VSX extensions.",
        ),
      );
    },
    source: "https://github.com/coder/code-server",
    aliases: [
      "VS Code",
      "vscode",
      "VS Code OSS",
      "Visual Studio Code",
      "Code OSS",
      "VS Code (Open Source)",
    ],
  },
  {
    id: "univer",
    name: "Univer Sheets",
    category: "Spreadsheets",
    get summary() {
      return m(
        msg("Build spreadsheets that save on this Mac and ask your agent about selected cells."),
      );
    },
    source: "https://github.com/dream-num/univer",
  },
  {
    id: "openclaw",
    name: "OpenClaw",
    category: "Developer tools",
    get summary() {
      return m(msg("Run a private local OpenClaw agent workspace and Control UI on this Mac."));
    },
    source: "https://github.com/openclaw/openclaw",
  },
  {
    id: "syncthing",
    name: "Syncthing",
    category: "Productivity",
    get summary() {
      return m(
        msg(
          "Keep folders in step with your other devices, privately and only once you choose to connect one.",
        ),
      );
    },
    source: "https://github.com/syncthing/syncthing",
  },
  {
    id: "open-webui",
    name: "Open WebUI",
    category: "Productivity",
    get summary() {
      return m(msg("Chat with AI models you connect, in a private workspace on this Mac."));
    },
    source: "https://github.com/open-webui/open-webui",
  },
  {
    id: "comfyui",
    name: "ComfyUI",
    category: "Design",
    get summary() {
      return m(msg("Build image workflows from nodes, running on this Mac."));
    },
    source: "https://github.com/Comfy-Org/ComfyUI",
  },
  {
    id: "markmap",
    name: "Markmap",
    category: "Diagrams",
    get summary() {
      return m(msg("Turn Markdown outlines into interactive mind maps."));
    },
    source: "https://github.com/markmap/markmap",
  },
  {
    id: "opencut",
    name: "OpenCut Classic",
    category: "Video",
    get summary() {
      return m(msg("Trim clips and arrange video, audio and titles on a timeline."));
    },
    source: "https://github.com/OpenCut-app/opencut-classic",
  },
  {
    id: "mermaid",
    name: "Mermaid Live Editor",
    category: "Diagrams",
    get summary() {
      return m(msg("Turn text into flowcharts and sequence diagrams."));
    },
    source: "https://github.com/mermaid-js/mermaid-live-editor",
  },
  {
    id: "super-productivity",
    name: "Super Productivity",
    category: "Productivity",
    get summary() {
      return m(msg("Plan tasks, block out time and track what you finish."));
    },
    source: "https://github.com/super-productivity/super-productivity",
  },
  {
    id: "squoosh",
    name: "Squoosh",
    category: "Photography",
    get summary() {
      return m(msg("Compress images and compare quality side by side."));
    },
    source: "https://github.com/GoogleChromeLabs/squoosh",
  },
  {
    id: "worldmonitor",
    name: "World Monitor",
    category: "Data",
    get summary() {
      return m(msg("Explore the public news dashboard. Settings reset on close."));
    },
    source: "https://github.com/koala73/worldmonitor",
  },
  {
    id: "jsoncrack",
    name: "JSON Crack",
    category: "Data",
    get summary() {
      return m(msg("Explore JSON as an interactive graph."));
    },
    source: "https://github.com/AykutSarac/jsoncrack.com",
  },
  {
    id: "stackedit",
    name: "StackEdit",
    category: "Writing",
    get summary() {
      return m(msg("Write Markdown with a live preview."));
    },
    source: "https://github.com/benweet/stackedit",
  },
  {
    id: "svgedit",
    name: "SVG-Edit",
    category: "Drawing",
    get summary() {
      return m(msg("Draw vector icons and edit SVG files."));
    },
    source: "https://github.com/SVG-Edit/svgedit",
  },
  {
    id: "graphviz",
    name: "Graphviz Online",
    category: "Diagrams",
    get summary() {
      return m(msg("Render DOT graphs and export diagrams."));
    },
    source: "https://github.com/dreampuf/GraphvizOnline",
  },
];
export const desktopOnlyApps = [...desktopTools, ...artcraftCatalog].filter(
  ({ id }) => !touchIds.has(id),
);
