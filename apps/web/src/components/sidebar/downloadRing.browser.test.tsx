import { describe, expect, it } from "vite-plus/test";

import { readDownloadRing } from "./downloadRing";

// Retired in the open (Steve, 11/5 11:40): this hook used to ramp to 18% within 400 ms, which is the
// "first 25% super fast then it stalls" he reported. There is no acknowledgement percentage now: the
// icon animates until the first byte event, and the number is exactly what the updater reported.
describe("readDownloadRing", () => {
  it("has no percentage and animates until the first byte event arrives", () => {
    expect(readDownloadRing({ active: true, realPercent: null }).percent).toBe(0);
    expect(readDownloadRing({ active: true, realPercent: null }).indeterminate).toBe(true);
    // The bridge's placeholder 0% is not progress either.
    expect(readDownloadRing({ active: true, realPercent: 0 }).indeterminate).toBe(true);
  });

  it("shows the real percent as soon as bytes arrive, and stops animating", () => {
    const ring = readDownloadRing({ active: true, realPercent: 3 });
    expect(ring.percent).toBe(3);
    expect(ring.indeterminate).toBe(false);
  });

  it("follows the reported number, including a reset, and caps before finished", () => {
    expect(readDownloadRing({ active: true, realPercent: 55 }).percent).toBe(55);
    expect(readDownloadRing({ active: true, realPercent: 12 }).percent).toBe(12);
    expect(readDownloadRing({ active: true, realPercent: 100 }).percent).toBe(99);
  });

  it("returns to zero when the download stops being active", () => {
    const ring = readDownloadRing({ active: false, realPercent: 40 });
    expect(ring.percent).toBe(0);
    expect(ring.indeterminate).toBe(false);
  });
});
