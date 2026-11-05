import { describe, expect, it } from "vite-plus/test";

import {
  RING_ACK_RAMP_MS,
  RING_ACK_RAMP_TARGET,
  resolveDownloadRingPercent,
} from "./desktopUpdateRing";

describe("download ring", () => {
  it("moves the ring within 100ms of the click, before any real event", () => {
    const at100 = resolveDownloadRingPercent({ elapsedMs: 100, realPercent: null, previous: null });
    expect(at100).toBeGreaterThan(0);
    expect(at100).toBeLessThan(RING_ACK_RAMP_TARGET);
  });

  it("reaches about a fifth of the ring by the end of the ramp", () => {
    expect(
      resolveDownloadRingPercent({
        elapsedMs: RING_ACK_RAMP_MS,
        realPercent: null,
        previous: null,
      }),
    ).toBeCloseTo(RING_ACK_RAMP_TARGET, 5);
  });

  it("creeps instead of freezing when no event arrives", () => {
    const later = resolveDownloadRingPercent({
      elapsedMs: RING_ACK_RAMP_MS + 3000,
      realPercent: null,
      previous: RING_ACK_RAMP_TARGET,
    });
    expect(later).toBeGreaterThan(RING_ACK_RAMP_TARGET);
    expect(later).toBeLessThan(50);
  });

  it("follows the real progress and never goes backwards", () => {
    expect(resolveDownloadRingPercent({ elapsedMs: 50, realPercent: 42, previous: 20 })).toBe(42);
    // A reset or out-of-order event must not rewind the ring.
    expect(resolveDownloadRingPercent({ elapsedMs: 900, realPercent: 5, previous: 60 })).toBe(60);
  });

  it("holds at 99 until the app reports the download finished", () => {
    expect(resolveDownloadRingPercent({ elapsedMs: 0, realPercent: 100, previous: 99 })).toBe(99);
  });
});
