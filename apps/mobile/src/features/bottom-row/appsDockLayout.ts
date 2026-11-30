export const MAX_VISIBLE_PINNED_DOCK_APPS = 4;

export function pinnedDockScrollLayout(appCount: number, buttonSize: number) {
  return {
    horizontal: true as const,
    showsHorizontalScrollIndicator: false as const,
    style: {
      width: Math.min(Math.max(0, appCount), MAX_VISIBLE_PINNED_DOCK_APPS) * buttonSize,
      flexGrow: 0 as const,
    },
  };
}
