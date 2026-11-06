type Rect = { x: number; y: number; width: number; height: number };
export type OverlayControlPoint = {
  action: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * Converts a control's rect inside the overlay document into the global point a real CGEvent
 * click must target. `click.swift` posts in global points with a top-left origin, and the
 * overlay window's own bounds are already in that space, so the document rect is offset by the
 * window origin and centred. Rounding keeps the point inside a 1px control.
 */
export function overlayControlPoints(
  window: Rect,
  rows: readonly { action: string; x: number; y: number; width: number; height: number }[],
): OverlayControlPoint[] {
  return rows.map((row) => ({
    action: row.action,
    x: Math.round(window.x + row.x + row.width / 2),
    y: Math.round(window.y + row.y + row.height / 2),
    width: Math.round(row.width),
    height: Math.round(row.height),
  }));
}
