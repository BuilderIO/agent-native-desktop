import { expect, it } from "vite-plus/test";
import t3Icon from "../../../../../assets/prod/t3-black-web-apple-touch-180.png";
import { openAppArtwork } from "./openAppIcons";
import { desktopPromoIds, featuredPitch } from "./storeFeatured";

it("keeps every Store pitch to one short sentence that fits a narrow card", () => {
  for (const id of desktopPromoIds) {
    const pitch = featuredPitch(id)!;
    expect(pitch.length, id).toBeLessThanOrEqual(64);
    expect(pitch, id).toMatch(/\.$/);
    expect(pitch, id).not.toMatch(/—/);
  }
  const vsCodePitch = featuredPitch("code-server")!;
  expect(vsCodePitch).toMatch(/open-source/i);
  expect(vsCodePitch).toMatch(/customiz/i);
  expect(vsCodePitch).not.toMatch(/\bbrowser\b/i);
});

it("uses the shared T3 lettering icon in Apps & Mods", () => {
  expect(openAppArtwork("t3")).toBe(t3Icon);
  expect(openAppArtwork("t3")).not.toMatch(/^data:image\/svg\+xml/);
});
