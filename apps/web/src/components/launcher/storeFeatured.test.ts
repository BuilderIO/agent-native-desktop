import { expect, it } from "vite-plus/test";
import { desktopPromoIds, featuredPitch } from "./storeFeatured";

it("keeps every Store pitch to one short sentence that fits a narrow card", () => {
  for (const id of desktopPromoIds) {
    const pitch = featuredPitch(id)!;
    expect(pitch.length, id).toBeLessThanOrEqual(64);
    expect(pitch, id).toMatch(/\.$/);
    expect(pitch, id).not.toMatch(/—/);
  }
});
