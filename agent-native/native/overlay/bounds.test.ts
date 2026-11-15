import { expect, it } from "vitest";
import { centeredOverlayX, overlayWorkArea, type OverlayScreen } from "./bounds.ts";

it("uses the work area of the display under the cursor", () => {
  const display = { workArea: { x: 1920, y: 24, width: 2560, height: 1400 } };
  const seen: { x: number; y: number }[] = [];
  const screen: OverlayScreen = {
    getCursorScreenPoint: () => ({ x: 2200, y: 500 }),
    getDisplayNearestPoint: (point) => {
      seen.push(point);
      return display;
    },
  };
  expect(overlayWorkArea(screen)).toEqual(display.workArea);
  expect(seen).toEqual([{ x: 2200, y: 500 }]);
});

it("centers the window horizontally in the work area", () => {
  expect(centeredOverlayX({ x: 0, y: 0, width: 1000, height: 800 }, 440)).toBe(280);
  expect(centeredOverlayX({ x: 1920, y: 24, width: 1000, height: 800 }, 440)).toBe(2200);
});
