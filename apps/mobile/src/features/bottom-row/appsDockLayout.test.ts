import { describe, expect, it } from "vite-plus/test";

import { MAX_VISIBLE_PINNED_DOCK_APPS, pinnedDockScrollLayout } from "./appsDockLayout";

describe("pinned dock scroll layout", () => {
  it("shows at most four icons in a horizontal scroll view without an indicator", () => {
    expect(MAX_VISIBLE_PINNED_DOCK_APPS).toBe(4);
    expect(pinnedDockScrollLayout(7, 40)).toEqual({
      horizontal: true,
      showsHorizontalScrollIndicator: false,
      style: { width: 160, flexGrow: 0 },
    });
  });

  it("uses only the width needed when four or fewer apps are pinned", () => {
    expect(pinnedDockScrollLayout(3, 40).style.width).toBe(120);
  });
});
