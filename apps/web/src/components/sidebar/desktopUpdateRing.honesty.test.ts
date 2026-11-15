import { describe, expect, it } from "vite-plus/test";

import { resolveDownloadRingPercent } from "./desktopUpdateRing";

describe("download ring reflects received bytes", () => {
  it("does not invent progress before the first byte event", () => {
    expect(resolveDownloadRingPercent(null)).toBe(0);
    expect(resolveDownloadRingPercent(0)).toBe(0);
  });

  it("does not draw beyond the current byte progress", () => {
    expect(resolveDownloadRingPercent(5)).toBeLessThanOrEqual(5);
  });
});
