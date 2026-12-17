import { expect, it } from "vite-plus/test";
import { mixCraft, promoMix } from "./storeMix";

it("separates an app from a Craft mod even at the end of the shuffle", () => {
  const input = ["mail-2", "photocraft-darkroom", "figcraft", "clips", "vectorcraft"];
  expect(mixCraft(input, (id) => id)).toEqual([
    "photocraft-darkroom",
    "mail-2",
    "figcraft",
    "clips",
    "vectorcraft",
  ]);
});

it("preserves varied starts and uses every possible separator without losing listings", () => {
  for (let mask = 0; mask < 256; mask++) {
    const items = Array.from({ length: 8 }, (_, i) => ({
      id: mask & (1 << i) ? "photocraft" : "t3",
      i,
    }));
    const mixed = mixCraft(items, (item) => item.id);
    const craft = items.filter((item) => item.id === "photocraft");
    expect(mixed.filter((item) => item.id === "photocraft")).toEqual(craft);
    expect(mixed.filter((item) => item.id === "t3")).toEqual(
      items.filter((item) => item.id === "t3"),
    );
    const pairs = (list: typeof mixed) =>
      list.filter((item, i) => item.id === "photocraft" && list[i + 1]?.id === "photocraft").length;
    const promos = promoMix(items, (item) => item.id);
    expect(pairs(promos)).toBe(0);
    expect(promos.filter((item) => item.id === "t3")).toEqual(
      items.filter((item) => item.id === "t3"),
    );
    expect(promos).toHaveLength(items.length - pairs(mixed));
    expect(pairs(mixed)).toBe(Math.max(0, 2 * craft.length - items.length - 1));
    if (!pairs(items)) expect(mixed).toEqual(items);
    if (craft.length < items.length) expect(pairs(mixed.slice(0, 2))).toBe(0);
  }
});
