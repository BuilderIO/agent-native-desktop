export const SCROLL_HIDE_DISTANCE = 36;
export const SCROLL_SHOW_DISTANCE = 22;
export const SCROLL_TOP_ZONE = 12;
const SCROLL_BOTTOM_ZONE = 10;

export interface ScrollChromeSample {
  readonly y: number;
  readonly viewportHeight: number;
  readonly contentHeight: number;
}

/** The farthest point scrolled in the direction opposite to the one that would flip the chrome. */
export interface ScrollChromeTracker {
  readonly anchorY: number;
}

export const initialScrollChromeTracker: ScrollChromeTracker = { anchorY: 0 };

/**
 * Safari-style hide-on-scroll: the chrome hides after a deliberate downward run and returns after
 * a shorter upward one or near the top. Rubber-band bounce past either edge moves nothing, so a
 * page bouncing at its end never flickers the bars.
 */
export function nextScrollChrome(
  collapsed: boolean,
  tracker: ScrollChromeTracker,
  sample: ScrollChromeSample,
): { readonly collapsed: boolean; readonly tracker: ScrollChromeTracker } {
  const { y, viewportHeight, contentHeight } = sample;
  if (y <= SCROLL_TOP_ZONE) return { collapsed: false, tracker: { anchorY: Math.max(0, y) } };
  if (contentHeight <= viewportHeight + SCROLL_HIDE_DISTANCE) {
    return { collapsed: false, tracker: { anchorY: y } };
  }
  if (y + viewportHeight >= contentHeight - SCROLL_BOTTOM_ZONE) {
    return { collapsed, tracker: { anchorY: y } };
  }
  if (collapsed) {
    if (tracker.anchorY - y >= SCROLL_SHOW_DISTANCE) {
      return { collapsed: false, tracker: { anchorY: y } };
    }
    return { collapsed, tracker: { anchorY: Math.max(tracker.anchorY, y) } };
  }
  if (y - tracker.anchorY >= SCROLL_HIDE_DISTANCE) {
    return { collapsed: true, tracker: { anchorY: y } };
  }
  return { collapsed, tracker: { anchorY: Math.min(tracker.anchorY, y) } };
}
