/**
 * Original picks the display under the cursor (main/index.js:220910-220934); we keep our own bottom anchor.
 */
export type OverlayRect = { x: number; y: number; width: number; height: number };
export type OverlayScreen = {
  getCursorScreenPoint(): { x: number; y: number };
  getDisplayNearestPoint(point: { x: number; y: number }): { workArea: OverlayRect };
};

/** The work area of the display under the cursor. Falls back to the primary display. */
export function overlayWorkArea(screen: OverlayScreen): OverlayRect {
  const point = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  return display.workArea;
}

/** Horizontal centring in the work area, rounded to whole pixels. */
export function centeredOverlayX(area: OverlayRect, width: number): number {
  return Math.round(area.x + (area.width - width) / 2);
}
