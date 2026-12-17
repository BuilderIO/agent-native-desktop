import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";

type ModDescriptor = {
  readonly id: "original-tabs" | "agent-mentions" | "independent-theme";
  readonly kind: "runtime-asset";
  readonly defaultOn: boolean;
  readonly inverted: boolean;
  readonly supports: (appId: string) => boolean;
};

// Existing profiles store opt-outs for theme and tabs, and opt-ins for mentions.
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
    defaultOn: true,
    inverted: false,
    supports: (appId) => appId === "figcraft" || appId === "photocraft",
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

export function defaultMods(appId: string): string[] {
  return Object.values(runtimeMods)
    .filter((mod) => mod.defaultOn !== mod.inverted && mod.supports(appId))
    .map((mod) => mod.id);
}

export function runtimeModEnabled(mod: ModDescriptor, flags: readonly string[]) {
  return flags.includes(mod.id) !== mod.inverted;
}
