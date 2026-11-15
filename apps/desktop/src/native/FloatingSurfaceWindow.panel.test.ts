import { describe, expect, it } from "vite-plus/test";

import { floatingSurfaceWindowConfig } from "./FloatingSurfaceWindow.ts";

/**
 * The panel style mask is what stops a press on a floating surface from activating the app and ordering a
 * merely-visible main window front (M5 item 1). These cases pin the composition, not the macOS behaviour.
 */
describe("floating surface window config", () => {
  it("adds the macOS panel type on darwin", () => {
    const config = { width: 404, height: 104, focusable: true, show: false };
    expect(floatingSurfaceWindowConfig(config, "darwin")).toEqual({
      ...config,
      type: "panel",
    });
  });

  it("leaves other platforms byte-identical", () => {
    const config = { width: 404, height: 104, focusable: true, show: false };
    expect(floatingSurfaceWindowConfig(config, "linux")).toBe(config);
    expect(floatingSurfaceWindowConfig(config, "win32")).toBe(config);
  });

  it("never overrides a type the surface asked for", () => {
    const config = { width: 404, height: 104, type: "textured" };
    expect(floatingSurfaceWindowConfig(config, "darwin")).toBe(config);
  });
});
