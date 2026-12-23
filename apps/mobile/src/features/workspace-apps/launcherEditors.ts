import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { msg } from "gt-react-native";
import { m } from "../../i18n/messages";
import { DESKTOP_ORIGIN_ALLOWLIST } from "@agent-native/shell/appProfile";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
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
    get tagline() {
      return m(msg("Draw and sketch"));
    },
  },
  {
    id: "jspaint",
    name: "JS Paint",
    category: "Drawing",
    icon: "palette",
    url: "https://jspaint.app/",
    get tagline() {
      return m(msg("Classic painting"));
    },
  },
]
  .map((app) =>
    Object.assign(app, { url: editorUrl(app, process.env.EXPO_PUBLIC_LAUNCHER_WEB_BASE) }),
  )
  .filter((app) => app.url);

// Public sites are Store choices. A paired Mac can supply a saved edition with
// the same id, but a Store entry alone never places an app on Home. `macFirst`
// sites open only after the person picks the website over a Mac.
export const webApps: ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly icon: string;
  readonly url: string;
  readonly macFirst?: boolean;
  readonly tagline?: string;
  /** Attribution shown in the app's details. */
  readonly note?: string;
  /** Why the app cannot open while its Mac is away. */
  readonly offline?: string;
}> = [
  {
    ...t3Web,
    macFirst: true,
    get note() {
      return m(msg("Agent-Native is independent of T3 Tools."));
    },
    get offline() {
      return m(msg("T3 Code uses the projects on it."));
    },
  },
  {
    id: "posthog",
    name: "PostHog",
    category: "Analytics",
    macFirst: true,
    icon: "posthog",
    url: "https://us.posthog.com/",
    get offline() {
      return m(msg("It uses your Mac’s sign-in."));
    },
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
