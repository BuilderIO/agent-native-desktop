import { describe, expect, it } from "vite-plus/test";
import { voicePillStyle, voicePillWaveBars } from "./VoicePill";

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

  it("matches the original bubble's per-state size and colour", () => {
    // .thoughtBubble in the original StatusIndicator styles.
    expect(voicePillStyle).toContain("border:1px solid #30302f"); // --neutral-700 = --vast-900
    expect(voicePillStyle).toContain("border-radius:22.5px");
    expect(voicePillStyle).toContain("border-color:#ffffff80"); // translucent-white 50%
    expect(voicePillStyle).toContain("background:#00000080"); // translucent-black 50%
    expect(voicePillStyle).toContain(".voice-pill--locked{width:102.5px}");
    expect(voicePillStyle).toContain("gap:4px;width:73px"); // .thoughtBubble > .rowContainer gap
    expect(voicePillStyle).toContain(".voice-pill--transcribing{width:98px;padding:6px 12px}");
    expect(voicePillStyle).toContain("border:1.5px solid #ee6a6a"); // --destructive-500
  });

  it("breathes with the original indicator's wave multipliers", () => {
    // The original applies scaleY(audio * barHeightScale) and a 1/1.2/1.5/1.1/1.3s wave.
    expect(voicePillStyle).toContain("@keyframes voice-pill-wave");
    // scaleY(calc(var(--audio-scale, 1) * var(--bar-height-scale, 1)))
    expect(voicePillStyle).toContain("var(--audio-scale, 1) * var(--bar-height-scale, 1)");
    expect(voicePillStyle).toContain("height:18px;padding:8px 4px;box-sizing:border-box");
    expect(voicePillStyle).toContain("min-height:2px;height:2px");
    for (const multiplier of ["1.2", "1.5", "1.1", "1.3"]) {
      expect(voicePillStyle).toContain(`* ${multiplier})`);
    }
  });
});
