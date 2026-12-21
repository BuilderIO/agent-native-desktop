import { artcraftCatalog } from "./artcraftCatalog.ts";
import { createRuntimeMods } from "../upstream/packages/mods/desktop/store/runtimeMods.ts";
export type { EditorTheme } from "../upstream/packages/mods/desktop/store/runtimeMods.ts";
export const {
  runtimeMods,
  hasEditorRecommendations,
  defaultMods,
  runtimeModEnabled,
  editorTheme,
  withEditorTheme,
} = createRuntimeMods((appId) =>
  artcraftCatalog.some((app) => app.id === appId && app.web?.matchTheme),
);

export function portableFlags(id: string) {
  const allowed = Object.values(runtimeMods)
    .filter((mod) => mod.supports(id))
    .map((mod) => mod.id);
  if (runtimeMods.theme.supports(id)) return [...allowed, "match-theme"] as const;
  return allowed;
}
