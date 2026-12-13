import * as Schema from "effect/Schema";

export const toolIds = ["alignment-grid", "layout-guides", "device-frame"] as const;
export type Tool = (typeof toolIds)[number];
export const frames = {
  phone: [390, 844],
  tablet: [768, 1024],
  desktop: [1440, 900],
} as const;
export const maxGuides = 32;
export const maxPosition = 16384;
export const maxFileSize = 8192;
const Spacing = Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 128 }));
const Guide = Schema.Struct({
  axis: Schema.Literals(["x", "y"]),
  at: Schema.Int.check(Schema.isBetween({ minimum: 20, maximum: maxPosition })),
});
export type Guide = typeof Guide.Type;
const Guides = Schema.Array(Guide).check(Schema.isMaxLength(maxGuides));
const Frame = Schema.Literals(["phone", "tablet", "desktop"]);
export const Preferences = Schema.Struct({
  spacing: Spacing,
  guides: Guides,
  frame: Frame,
  hidden: Schema.Array(Schema.Literals(toolIds)),
});
export type Preferences = typeof Preferences.Type;
export const defaults: Preferences = { spacing: 16, guides: [], frame: "phone", hidden: [] };

const header = {
  version: Schema.Literal(1),
  name: Schema.String.check(
    Schema.isTrimmed(),
    Schema.isBetweenLength(1, 64),
    Schema.isPattern(/^[^\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+$/u),
  ),
};
export const Recipe = Schema.Union([
  Schema.Struct({ ...header, mod: Schema.Literal("alignment-grid"), spacing: Spacing }),
  Schema.Struct({ ...header, mod: Schema.Literal("layout-guides"), guides: Guides }),
  Schema.Struct({ ...header, mod: Schema.Literal("device-frame"), frame: Frame }),
]);
export type Recipe = typeof Recipe.Type;
export const Recipes = Schema.Array(Recipe);

const parseRecipe = Schema.decodeUnknownOption(Schema.fromJsonString(Recipe), {
  onExcessProperty: "error",
});

export async function readRecipe(file: File) {
  if (!/\.json$/i.test(file.name) || file.size > maxFileSize) return null;
  const result = parseRecipe(await file.text());
  return result._tag === "Some" ? result.value : null;
}

export function makeRecipe(name: string, mod: Tool, values: Preferences): Recipe {
  const base = { version: 1, name: name.trim() } as const;
  switch (mod) {
    case "alignment-grid":
      return { ...base, mod, spacing: values.spacing };
    case "layout-guides":
      return { ...base, mod, guides: values.guides };
    case "device-frame":
      return { ...base, mod, frame: values.frame };
  }
}

export function applyRecipe(current: Preferences, recipe: Recipe): Preferences {
  const hidden = current.hidden.filter((id) => id !== recipe.mod);
  switch (recipe.mod) {
    case "alignment-grid":
      return { ...current, hidden, spacing: recipe.spacing };
    case "layout-guides":
      return { ...current, hidden, guides: recipe.guides };
    case "device-frame":
      return { ...current, hidden, frame: recipe.frame };
  }
}

// Only a complete recipe is actionable. Never interpret surrounding prose or source code.
export function recipeFromReply(text: string) {
  if (text.length > maxFileSize) return null;
  const clean = text.trim();
  const json = /^```json\s+([\s\S]+?)\s*```$/i.exec(clean)?.[1] ?? clean;
  if (new TextEncoder().encode(json).byteLength > maxFileSize) return null;
  const parsed = parseRecipe(json);
  return parsed._tag === "Some" ? parsed.value : null;
}
