import { DESKTOP_ORIGIN_ALLOWLIST } from "@agent-native/shell/appProfile";
import { artcraftCatalog, type ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import type { Preferences } from "../../persistence/mobile-preferences";

export type LauncherApps = NonNullable<Preferences["launcherApps"]>;
export type EditorMode = LauncherApps[string];

const editorIcons: Readonly<Record<string, string>> = {
  excalidraw: "hexagon",
  figcraft: "diamond",
  photocraft: "palette",
  vectorcraft: "signature",
  gridcraft: "table",
  deckcraft: "presentation",
  filmcraft: "video",
  cadcraft: "cube",
  solidcraft: "cube",
  artcraft: "wand",
  soundcraft: "microphone",
  pdfcraft: "file",
  mailcraft: "mail",
  notecraft: "notes",
  wordcraft: "article",
};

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

export const editors = [
  {
    id: "excalidraw",
    name: "Excalidraw",
    category: "Whiteboard",
    url: "https://excalidraw.com/",
  },
  ...artcraftCatalog,
].map((app) => ({
  id: app.id,
  name: app.name,
  category: app.category,
  icon: editorIcons[app.id] ?? "apps",
  url: editorUrl(app, process.env.EXPO_PUBLIC_LAUNCHER_WEB_BASE),
}));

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
