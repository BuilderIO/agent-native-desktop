import { expect, it } from "vite-plus/test";
import { overlayControlPoints } from "./VoiceOverlayControlPoints.ts";

// The overlay window sits at the bottom centre of the cursor display; the notice's two actions
// are laid out inside it. A real CGEvent click must land on the control's global centre.
const window = { x: 1320, y: 700, width: 440, height: 300 };

it("offsets a document rect by the window origin and centres it", () => {
  const points = overlayControlPoints(window, [
    { action: "retry", x: 200, y: 240, width: 60, height: 36 },
    { action: "history", x: 268, y: 240, width: 120, height: 36 },
  ]);
  expect(points).toEqual([
    { action: "retry", x: 1550, y: 958, width: 60, height: 36 },
    { action: "history", x: 1648, y: 958, width: 120, height: 36 },
  ]);
});

it("keeps a 1px control's point inside it", () => {
  const [point] = overlayControlPoints({ x: 0, y: 0, width: 10, height: 10 }, [
    { action: "retry", x: 4, y: 4, width: 1, height: 1 },
  ]);
  expect(point).toEqual({ action: "retry", x: 5, y: 5, width: 1, height: 1 });
});

it("returns no points when the document has no controls", () => {
  expect(overlayControlPoints(window, [])).toEqual([]);
});
