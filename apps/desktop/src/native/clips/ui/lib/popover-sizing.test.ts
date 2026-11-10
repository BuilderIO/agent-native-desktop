import { describe, expect, it } from "vite-plus/test";
import {
  POPOVER_RESIZE_SETTLE_MS,
  getPopoverAutoSizeOptions,
  shouldResizePopover,
} from "./popover-sizing.ts";

// Source lib/popover-sizing.ts 3-17 and app.tsx 1004-1018.
describe("popover auto-size", () => {
  it("only resizes while the recorder is visible and not starting", () => {
    expect(getPopoverAutoSizeOptions("recorder", true, false)).toEqual({
      disabled: false,
      width: 320,
    });
    expect(getPopoverAutoSizeOptions("recorder", false, false).disabled).toBe(true);
    expect(getPopoverAutoSizeOptions("recorder", true, true).disabled).toBe(true);
    expect(getPopoverAutoSizeOptions("settings", false, true)).toEqual({
      disabled: false,
      width: 720,
    });
    expect(getPopoverAutoSizeOptions("memory", true, false).width).toBe(440);
  });

  it("ignores sub-threshold changes and keeps an 80ms settle", () => {
    const last = { height: 340, width: 320 };
    expect(shouldResizePopover({ height: 341, width: 320 }, last)).toBe(false);
    expect(shouldResizePopover({ height: 342, width: 320 }, last)).toBe(true);
    // The width threshold is 1px in the source, so any whole-pixel width change resizes.
    expect(shouldResizePopover({ height: 340, width: 319 }, last)).toBe(true);
    expect(shouldResizePopover({ height: 0, width: 320 }, last)).toBe(false);
    expect(POPOVER_RESIZE_SETTLE_MS).toBe(80);
  });
});
