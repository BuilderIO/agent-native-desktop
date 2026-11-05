import { describe, expect, it } from "vite-plus/test";

import { resolveDownloadRingPercent } from "./desktopUpdateRing";

// Retired in the open (Steve, 11/5 11:40): this file used to assert a ramp to ~18% within 400 ms and
// a creep ceiling of 32%, which is the "first 25% super fast then it stalls" he reported. The ring
// now has no acknowledgement percentage at all — the icon animates instead — and shows real bytes.
describe("download ring", () => {
  it("shows nothing until the app reports received bytes", () => {
    expect(resolveDownloadRingPercent(null)).toBe(0);
    expect(resolveDownloadRingPercent(0)).toBe(0);
  });

  it("shows exactly the real bytes, and never beyond them", () => {
    expect(resolveDownloadRingPercent(2)).toBe(2);
    expect(resolveDownloadRingPercent(11.4)).toBe(11.4);
  });

  it("holds at 99 until the app reports the download finished", () => {
    expect(resolveDownloadRingPercent(100)).toBe(99);
  });
});
