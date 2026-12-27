import { expect, it } from "vite-plus/test";
import { mixCraft, splitHighlights } from "./storeMix";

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
    expect(pairs(mixed)).toBe(Math.max(0, 2 * craft.length - items.length - 1));
    if (!pairs(items)) expect(mixed).toEqual(items);
    if (craft.length < items.length) expect(pairs(mixed.slice(0, 2))).toBe(0);
  }
});

it("limits highlights without dropping surplus Craft picks or ordinary listings", () => {
  const input = [
    "helio",
    "syncthing",
    "clips",
    "musescore",
    "missing",
    "figcraft",
    "photocraft",
    "cadcraft",
  ];
  const split = (ids: string[]) =>
    splitHighlights(
      ids,
      (id) => id,
      (id) => id !== "missing",
    );
  expect(split(["openwhispr"])).toEqual({ highlights: [], rows: ["openwhispr"] });
  expect(split(["meetily"])).toEqual({ highlights: [], rows: ["meetily"] });
  expect(split(["hex"])).toEqual({ highlights: [], rows: ["hex"] });
  expect(split(["jspaint"])).toEqual({ highlights: [], rows: ["jspaint"] });
  expect(split(input)).toEqual({
    highlights: ["figcraft", "photocraft"],
    rows: [...input.slice(0, 5), "cadcraft"],
  });
  expect(split(input.slice(0, 6)).highlights).toEqual(["figcraft"]);
  expect(split(input.slice(0, 5)).highlights).toEqual([]);
  expect(split(input.toReversed()).highlights).toEqual(["cadcraft", "photocraft"]);
});

it("keeps first-party apps in the catalog without promoting them", () => {
  const ids = ["mail-2", "calendar-2", "clips", "design", "mailcraft", "designcraft"];
  expect(
    splitHighlights(
      ids,
      (id) => id,
      () => true,
    ),
  ).toEqual({
    highlights: ["mailcraft", "designcraft"],
    rows: ids.slice(0, 4),
  });
});
