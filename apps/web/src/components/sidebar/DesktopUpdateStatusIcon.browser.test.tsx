import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { DesktopUpdateStatusIcon } from "./DesktopUpdateStatusIcon";

// Steve, 11/5 11:40: the ring used to race ahead of the real download. Rendered, an indeterminate
// download must show movement (a spinning arc) and no percentage of its own.
describe("DesktopUpdateStatusIcon while downloading", () => {
  it("animates the arc and holds no percentage before bytes arrive", async () => {
    await using _screen = await render(
      <DesktopUpdateStatusIcon status="downloading" downloadPercent={null} />,
    );
    const arc = document.querySelector("svg.animate-spin");
    expect(arc).not.toBeNull();
    expect(document.body.textContent ?? "").not.toMatch(/%/);
  });

  it("draws a static sweep with the real arc once bytes arrive", async () => {
    await using _screen = await render(
      <DesktopUpdateStatusIcon status="downloading" downloadPercent={40} />,
    );
    expect(document.querySelector("svg.animate-spin")).toBeNull();
    const circles = [...document.querySelectorAll("svg circle")];
    const progress = circles.at(-1);
    expect(progress).toBeDefined();
    const dasharray = progress!.getAttribute("stroke-dasharray") ?? "";
    // A determinate ring is the whole circumference with an offset, not a short dashed arc.
    expect(Number.parseFloat(dasharray)).toBeGreaterThan(80);
  });
});
