import { describe, expect, it } from "vite-plus/test";
import {
  applyRecipe,
  defaults,
  makeRecipe,
  maxFileSize,
  maxGuides,
  readRecipe,
  recipeFromReply,
  toolIds,
} from "./designRecipes";

const file = (data: unknown) => new File([JSON.stringify(data)], "test.json");

describe("design recipes", () => {
  it("round-trips each mod independently and unhides only the requested tool", async () => {
    const prefs = {
      spacing: 24,
      guides: [{ axis: "y", at: 400 }],
      frame: "desktop",
      hidden: toolIds,
    } as const;
    for (const mod of toolIds) {
      const recipe = makeRecipe("  Landing page  ", mod, prefs);
      const loaded = await readRecipe(file(recipe));
      expect(loaded).toEqual(recipe);
      expect(loaded?.name).toBe("Landing page");
      expect(applyRecipe({ ...defaults, hidden: toolIds }, loaded!)).toEqual({
        spacing: mod === "alignment-grid" ? 24 : defaults.spacing,
        guides: mod === "layout-guides" ? prefs.guides : [],
        frame: mod === "device-frame" ? "desktop" : defaults.frame,
        hidden: toolIds.filter((id) => id !== mod),
      });
    }
  });

  it("rejects unknown fields, unsupported versions, malformed values and oversized files", async () => {
    const grid = makeRecipe("Baseline", "alignment-grid", defaults);
    const guides = makeRecipe("Columns", "layout-guides", defaults);
    for (const invalid of [
      { ...grid, version: 2 },
      { ...grid, mod: "custom" },
      { ...grid, script: "extra" },
      { ...grid, name: " " },
      { ...grid, name: "a\u202eb" },
      { ...grid, spacing: 1 },
      { ...grid, spacing: 129 },
      { ...grid, spacing: 8.5 },
      { ...grid, spacing: "16" },
      { ...guides, guides: [{ axis: "x", at: 42, script: "extra" }] },
      { ...guides, guides: [{ axis: "x", at: -1 }] },
      {
        ...guides,
        guides: Array.from({ length: maxGuides + 1 }, (_, i) => ({ axis: "y", at: 100 + i })),
      },
      { ...makeRecipe("Screen", "device-frame", defaults), frame: "other" },
    ])
      expect(await readRecipe(file(invalid))).toBeNull();
    expect(await readRecipe(new File(["{"], "invalid.json"))).toBeNull();
    expect(await readRecipe(new File([JSON.stringify(grid)], "test.js"))).toBeNull();
    expect(
      await readRecipe(new File([" ".repeat(maxFileSize), JSON.stringify(grid)], "large.json")),
    ).toBeNull();
  });
});

it("only offers complete, data-only chat recipes", () => {
  const recipe = makeRecipe("Grid", "alignment-grid", defaults);
  const json = JSON.stringify(recipe);
  expect(recipeFromReply(json)).toEqual(recipe);
  expect(recipeFromReply("\x60\x60\x60json\n" + json + "\n\x60\x60\x60")).toEqual(recipe);
  for (const invalid of [
    "Try " + json,
    json + json,
    JSON.stringify({ ...recipe, script: "extra" }),
    " ".repeat(maxFileSize) + json,
  ])
    expect(recipeFromReply(invalid)).toBeNull();
});
