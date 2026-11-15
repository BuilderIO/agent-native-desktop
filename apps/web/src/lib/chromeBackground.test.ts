import { expect, it } from "vite-plus/test";
import { resolveChromeBackground } from "./chromeBackground";

it("lets an open app's adopted surface win over the shell's own chrome colour", () => {
  // The theme sync used to repaint html/body with the shell's colour and overwrote the adoption in dark mode.
  expect(
    resolveChromeBackground({
      adoptedAppSurface: "rgb(10, 10, 10)",
      themeChromeColor: "rgb(33, 33, 33)",
      surfaceColor: null,
      bodyColor: "rgb(255, 255, 255)",
    }),
  ).toBe("rgb(10, 10, 10)");
});

it("keeps the existing precedence when no app is open", () => {
  expect(
    resolveChromeBackground({
      adoptedAppSurface: null,
      themeChromeColor: "rgb(1, 2, 3)",
      surfaceColor: "rgb(4, 5, 6)",
      bodyColor: "rgb(7, 8, 9)",
    }),
  ).toBe("rgb(1, 2, 3)");
  expect(
    resolveChromeBackground({
      adoptedAppSurface: undefined,
      themeChromeColor: null,
      surfaceColor: "rgb(4, 5, 6)",
      bodyColor: "rgb(7, 8, 9)",
    }),
  ).toBe("rgb(4, 5, 6)");
  expect(
    resolveChromeBackground({
      adoptedAppSurface: null,
      themeChromeColor: null,
      surfaceColor: null,
      bodyColor: null,
    }),
  ).toBeNull();
});
