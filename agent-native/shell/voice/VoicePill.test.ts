import { describe, expect, it } from "vite-plus/test";
import { voicePillWaveBars } from "./VoicePill";

describe("voice pill waveform", () => {
  it("uses the original status indicator's ten-bar center-bulge profile", () => {
    // The original renders Array(10) bars with a stagger out from the centre pair.
    expect(voicePillWaveBars).toHaveLength(10);
    expect(voicePillWaveBars.map((bar) => Math.round(bar.delaySeconds * 10) / 10)).toEqual([
      0, 0.1, 0.2, 0.3, 0.4, -0.5, -0.4, -0.3, -0.2, -0.1,
    ]);
    // heightScale = max(0, 1 - |4.5 - i|^2 / 48).
    expect(voicePillWaveBars[0]!.heightScale).toBeCloseTo(0.578125, 6);
    expect(voicePillWaveBars[4]!.heightScale).toBeCloseTo(1 - 0.25 / 48, 6);
    for (let index = 0; index < voicePillWaveBars.length; index++) {
      expect(voicePillWaveBars[index]!.heightScale).toBeCloseTo(
        voicePillWaveBars[9 - index]!.heightScale,
        6,
      );
    }
    expect(voicePillWaveBars[4]!.heightScale).toBeGreaterThan(voicePillWaveBars[0]!.heightScale);
  });
});
