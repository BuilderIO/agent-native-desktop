import { artcraftCatalog } from "./artcraftCatalog.ts";
import { createRuntimeMods } from "../upstream/packages/mods/desktop/store/runtimeMods.ts";
export type { EditorTheme } from "../upstream/packages/mods/desktop/store/runtimeMods.ts";

const created = createRuntimeMods((appId) =>
  artcraftCatalog.some((app) => app.id === appId && app.web?.matchTheme),
);
const defaultPhotoFill = {
  id: "photo-fill",
  kind: "runtime-asset",
  defaultOn: false,
  inverted: false,
  supports: (appId: string) => appId === "photocraft",
} as const;

export const runtimeMods = {
  ...created.runtimeMods,
  photoFill:
    "photoFill" in created.runtimeMods
      ? (created.runtimeMods.photoFill as typeof defaultPhotoFill)
      : defaultPhotoFill,
};

export const { hasEditorRecommendations, defaultMods, editorTheme, withEditorTheme } = created;

export function runtimeModEnabled(
  mod: (typeof runtimeMods)[keyof typeof runtimeMods],
  flags: Parameters<typeof created.runtimeModEnabled>[1],
): boolean {
  return created.runtimeModEnabled(
    mod as Parameters<typeof created.runtimeModEnabled>[0],
    flags,
  );
}

export function portableFlags(id: string) {
  const allowed = Object.values(runtimeMods)
    .filter((mod) => mod.supports(id))
    .map((mod) => mod.id);
  if (runtimeMods.theme.supports(id)) return [...allowed, "match-theme"] as const;
  return allowed;
}
