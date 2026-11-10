// Source lib/popover-sizing.ts 3-17 and app.tsx usePopoverAutoSize (987-1030): the popover asks the host to resize only
// while it is visible and no start is pending, sizes to the view's width, and ignores changes under 2px in height or 1px
// in width so a settling layout cannot spin the window server.
export type PopoverAutoSizeView = "recorder" | "settings" | "memory";

const POPOVER_RESIZE_THRESHOLD_PX = 2;
const POPOVER_RESIZE_WIDTH_THRESHOLD_PX = 1;
export const POPOVER_RESIZE_SETTLE_MS = 80;

export function getPopoverAutoSizeOptions(
  view: PopoverAutoSizeView,
  popoverVisible: boolean,
  recordingStartPending: boolean,
): { disabled: boolean; width: number } {
  const isSettings = view === "settings";
  return {
    disabled: !isSettings && (!popoverVisible || recordingStartPending),
    width: isSettings ? 720 : view === "memory" ? 440 : 320,
  };
}

/** The source's `push()` guard (app.tsx 1004-1018): below the thresholds, the size is left alone. */
export function shouldResizePopover(
  next: { height: number; width: number },
  last: { height: number; width: number },
): boolean {
  if (!(next.height > 0)) return false;
  return (
    Math.abs(next.height - last.height) >= POPOVER_RESIZE_THRESHOLD_PX ||
    Math.abs(next.width - last.width) >= POPOVER_RESIZE_WIDTH_THRESHOLD_PX
  );
}
