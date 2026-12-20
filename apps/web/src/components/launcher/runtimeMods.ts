import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { createRuntimeMods } from "../../../../../agent-native/upstream/packages/mods/desktop/store/runtimeMods.ts";
export type { EditorTheme } from "../../../../../agent-native/upstream/packages/mods/desktop/store/runtimeMods.ts";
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
