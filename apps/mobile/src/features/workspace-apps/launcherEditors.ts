import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { msg } from "gt-react-native";
import { m } from "../../i18n/messages";
import { DESKTOP_ORIGIN_ALLOWLIST } from "@agent-native/shell/appProfile";
import { artcraftCatalog, type ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { isLocalWebEditable, isLocalWebId } from "@t3tools/shared/localWebApps";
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
const desktopTools = [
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
      return m(msg("Edit a video on a timeline and preview it locally."));
    },
    source: "https://github.com/heygen-com/hyperframes",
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
    name: "Code OSS",
    category: "Developer tools",
    get summary() {
      return m(
        msg("Edit a local project in Code OSS with Open VSX extensions and a private profile."),
      );
    },
    source: "https://github.com/coder/code-server",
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
// A local web app is advertised only once the desktop can Get it, so Memos stays out of this list
// until prompt editing enables it.
export const desktopOnlyApps = [...desktopTools, ...artcraftCatalog].filter(
  ({ id }) => !touchIds.has(id) && (!isLocalWebId(id) || isLocalWebEditable(id)),
);
