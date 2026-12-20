import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";

type ModDescriptor = {
  readonly id:
    | "original-tabs"
    | "agent-mentions"
    | "independent-theme"
    | "color-variants"
    | "photo-copy";
  readonly kind: "runtime-asset";
  readonly defaultOn: boolean;
  readonly inverted: boolean;
  readonly supports: (appId: string) => boolean;
};

// Keep the original stored flag polarity, including prior opt-outs.
export const runtimeMods = {
  tabs: {
    id: "original-tabs",
    kind: "runtime-asset",
    defaultOn: false,
    inverted: true,
    supports: (appId) => appId === "figcraft",
  },
  mentions: {
    id: "agent-mentions",
    kind: "runtime-asset",
    defaultOn: false,
    inverted: false,
    supports: (appId) => appId === "figcraft" || appId === "photocraft",
  },
  colorVariants: {
    id: "color-variants",
    kind: "runtime-asset",
    defaultOn: false,
    inverted: false,
    supports: (appId) => appId === "figcraft",
  },
  photoCopy: {
    id: "photo-copy",
    kind: "runtime-asset",
    defaultOn: false,
    inverted: false,
    supports: (appId) => appId === "figcraft",
  },
  theme: {
    id: "independent-theme",
    kind: "runtime-asset",
    defaultOn: true,
    inverted: true,
    supports: (appId) =>
      appId === "t3" || artcraftCatalog.some((app) => app.id === appId && app.web?.matchTheme),
  },
} as const satisfies Record<string, ModDescriptor>;

export function hasEditorRecommendations(appId: string) {
  return Object.values(runtimeMods).some((mod) => mod !== runtimeMods.theme && mod.supports(appId));
}

export function defaultMods(appId: string): string[] {
  return Object.values(runtimeMods)
    .filter((mod) => mod.defaultOn !== mod.inverted && mod.supports(appId))
    .map((mod) => mod.id);
}

export function runtimeModEnabled(mod: ModDescriptor, flags: readonly string[]) {
  return flags.includes(mod.id) !== mod.inverted;
}

export type EditorTheme = "default" | "own" | "match";

export function editorTheme(flags: readonly string[]): EditorTheme {
  if (flags.includes(runtimeMods.theme.id)) return "own";
  return flags.includes("match-theme") ? "match" : "default";
}

export function withEditorTheme(flags: readonly string[], theme: EditorTheme) {
  const mods = flags.filter((flag) => flag !== runtimeMods.theme.id && flag !== "match-theme");
  if (theme !== "default") mods.push(theme === "own" ? runtimeMods.theme.id : "match-theme");
  return mods;
}
