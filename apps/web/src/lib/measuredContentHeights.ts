const MAX_MEASURED_CONTENT_HEIGHTS = 200;

// The height each embedded page last reported, so a remounted frame opens at it before its page loads.
export const measuredContentHeights = new Map<string, number>();

export function rememberContentHeight(key: string, height: number) {
  measuredContentHeights.delete(key);
  measuredContentHeights.set(key, height);
  if (measuredContentHeights.size > MAX_MEASURED_CONTENT_HEIGHTS) {
    const oldest = measuredContentHeights.keys().next().value;
    if (oldest !== undefined) measuredContentHeights.delete(oldest);
  }
}
