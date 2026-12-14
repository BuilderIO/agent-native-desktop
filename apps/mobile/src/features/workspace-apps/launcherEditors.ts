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
export const desktopOnlyApps = artcraftCatalog
  .filter(({ id }) => !touchIds.has(id))
  .map(({ id, name, category, summary, source }) => ({ id, name, category, summary, source }));
