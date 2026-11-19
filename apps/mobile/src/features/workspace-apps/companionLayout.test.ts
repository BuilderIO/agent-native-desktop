import { describe, expect, it } from "vite-plus/test";
import { companionLayout } from "./companionLayout";

const viewport = { width: 951, height: 669, preferredWidth: 380, originX: 0, reservedRegions: [] };

describe("companion layout", () => {
  it("keeps the outer display, portrait inner display and narrow windows single column", () => {
    for (const [width, height] of [
      [466, 678],
      [669, 951],
      [678, 466],
      [700, 500],
    ]) {
      expect(companionLayout({ ...viewport, width: width!, height: height! })).toBeNull();
    }
  });

  it("bounds a resized chat while keeping both panes usable as the window changes", () => {
    expect(companionLayout(viewport)).toMatchObject({
      chatWidth: 380,
      appLeft: 392,
      appWidth: 559,
    });
    expect(companionLayout({ ...viewport, preferredWidth: 100 })).toMatchObject({ chatWidth: 320 });
    expect(companionLayout({ ...viewport, preferredWidth: 900 })).toMatchObject({
      chatWidth: 619,
      appWidth: 320,
    });
    expect(companionLayout({ ...viewport, width: 720, preferredWidth: 619 })).toMatchObject({
      chatWidth: 388,
      appWidth: 320,
    });
  });

  it("keeps both panes on their side of a hinge, including an inset workspace", () => {
    const reservedRegions = [{ kind: "division", x: 470, y: 0, width: 20, height: 669 }] as const;
    expect(companionLayout({ ...viewport, reservedRegions, originX: 20, width: 911 })).toEqual({
      chatWidth: 450,
      appLeft: 470,
      appWidth: 441,
      dividerWidth: 20,
      fixed: true,
    });
    expect(companionLayout({ ...viewport, reservedRegions, originX: 200 })).toBeNull();
    expect(
      companionLayout({ ...viewport, reservedRegions: [{ ...reservedRegions[0], height: 24 }] }),
    ).toMatchObject({ fixed: false });
  });
});
