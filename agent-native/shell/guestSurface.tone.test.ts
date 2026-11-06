// Shell chrome that sits ON an adopted app surface must follow that surface's polarity. Measured on the installed 0.2.307
// build: LIGHT mode with a dark app open painted the app-pane title rgb(38 38 38) over rgb(10 10 10) - 1.31:1, unreadable
// (dark mode: 18.16:1). The frozen guestSurface.test.ts keeps asserting the surface attribute/variable pair it always
// asserted; the on-surface values are new behaviour and are pinned here.
// @effect-diagnostics nodeBuiltinImport:off
import { expect, it } from "vite-plus/test";

import {
  GUEST_SURFACE_ATTRIBUTE,
  GUEST_SURFACE_HAIRLINE_VARIABLE,
  GUEST_SURFACE_ON_SURFACE_MUTED_VARIABLE,
  GUEST_SURFACE_ON_SURFACE_VARIABLE,
  GUEST_SURFACE_VARIABLE,
  applyGuestSurface,
  guestSurfaceTone,
} from "./guestSurface.ts";

const fakeElement = () => {
  const attributes = new Map<string, string>();
  const properties = new Map<string, string>();
  return {
    attributes,
    properties,
    element: {
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      removeAttribute: (name: string) => attributes.delete(name),
      style: {
        setProperty: (name: string, value: string) => properties.set(name, value),
        removeProperty: (name: string) => properties.delete(name),
      },
    } as never,
  };
};

it("reads the polarity of the colour the guest actually paints", () => {
  const cases: ReadonlyArray<[string | null, "dark" | "light" | null]> = [
    ["rgb(10, 10, 10)", "dark"], // what the embedded apps paint today
    ["rgb(0, 0, 0)", "dark"],
    ["rgb(26, 26, 26)", "dark"],
    ["rgb(255, 255, 255)", "light"],
    ["rgb(247, 247, 247)", "light"],
    [null, null],
    ["transparent", null],
    ["rgba(10, 10, 10, 0.5)", null],
  ];
  for (const [value, expected] of cases)
    expect(guestSurfaceTone(value), String(value)).toBe(expected);
});

it("puts the boundary where the rest of the app puts it", () => {
  // 0.179 relative luminance, the threshold apps/web/src/themePalette.ts already uses; for an equal-RGB grey the
  // crossover is 117/118 - I guessed 115 first and the test corrected me.
  expect(guestSurfaceTone("rgb(118, 118, 118)")).toBe("light");
  expect(guestSurfaceTone("rgb(117, 117, 117)")).toBe("dark");
});

it("gives the shell readable text for a dark adopted surface, and clears it again", () => {
  const dark = fakeElement();
  applyGuestSurface("rgb(10, 10, 10)", dark.element);
  expect(dark.attributes.get(GUEST_SURFACE_ATTRIBUTE)).toBe("rgb(10, 10, 10)");
  expect(dark.properties.get(GUEST_SURFACE_VARIABLE)).toBe("rgb(10, 10, 10)");
  // the values measured as readable on rgb(10 10 10)
  expect(dark.properties.get(GUEST_SURFACE_ON_SURFACE_VARIABLE)).toBe("rgb(245 245 245)");
  expect(dark.properties.get(GUEST_SURFACE_ON_SURFACE_MUTED_VARIABLE)).toBe("rgb(163 163 163)");
  expect(dark.properties.get(GUEST_SURFACE_HAIRLINE_VARIABLE)).toBe("rgb(255 255 255 / 14%)");

  const light = fakeElement();
  applyGuestSurface("rgb(255, 255, 255)", light.element);
  expect(light.properties.get(GUEST_SURFACE_ON_SURFACE_VARIABLE)).toBe("rgb(38 38 38)");

  // clearing the adoption clears the on-surface values too, so the shell falls back to its own mode
  applyGuestSurface(null, dark.element);
  expect(dark.attributes.has(GUEST_SURFACE_ATTRIBUTE)).toBe(false);
  expect(dark.properties.has(GUEST_SURFACE_ON_SURFACE_VARIABLE)).toBe(false);
  expect(dark.properties.has(GUEST_SURFACE_HAIRLINE_VARIABLE)).toBe(false);
});
