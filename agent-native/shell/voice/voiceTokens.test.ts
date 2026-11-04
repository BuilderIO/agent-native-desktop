import * as NodeFS from "node:fs";
import { describe, expect, it } from "vite-plus/test";

const voiceCss = NodeFS.readFileSync(new URL("./voice.css", import.meta.url), "utf8");

describe("voice result accent tokens", () => {
  it("uses the original brand-500 accent for the voice bar, connector and speed", () => {
    // The original theme's --brand-500 / --accent-dawn is #f0d7ff, and the real
    // onboarding-result bar renders green 215 like the source, not 207.
    expect(voiceCss).not.toContain("#edcff9");
    expect((voiceCss.match(/#f0d7ff/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });

  it("uses the original typing-speed result bar tokens", () => {
    // Original tokens: comparisonRow 563px 1fr; bar 36px/radius 4px;
    // typing benchmark bar fixed 175px, voice bar 100%; sand-600 #eeebe3.
    expect(voiceCss).toContain("minmax(0, 563px) 1fr");
    expect(voiceCss).toContain("width: 175px;");
    expect(voiceCss).toContain("height: 36px;");
    expect(voiceCss).toContain("border-radius: 4px;");
    expect(voiceCss).toContain("background: #eeebe3;");
    // Original continueButton: width 355px, sand-600 background, vast-950 text.
    expect(voiceCss).toContain("width: clamp(220px, 26.3cqw, 355px);");
    expect(voiceCss).toContain("color: #1a1a1a;");
    // Original multiplierSubtitle heading(lg): 24px/32px weight 600.
    expect(voiceCss).toContain("line-height: clamp(18px, 2.4cqw, 32px);");
  });

  it("uses the original onboarding progress bar tokens", () => {
    // Original progress tracker: 2px track #eeebe3 with a brand-700 #a26ec1 fill.
    expect(voiceCss).toContain(".voice-setup__progress {");
    expect(voiceCss).toContain("background: #a26ec1;");
  });

  it("uses the original onboarding header and subheading tokens", () => {
    // Original kd shell (source ...:66743): .header heading(2xl) sans
    // 32px/40px weight 600; .subheading body(lg, regular) 18px/28px weight
    // 400, max-width 520px; .headerGroup gap 16px.
    expect(voiceCss).toContain("font-size: 32px;");
    expect(voiceCss).toContain("line-height: 40px;");
    expect(voiceCss).toContain("max-width: 520px;");
  });

  it("uses the original progress tracker overline tokens", () => {
    // Original .progressTrackerText is overline(sm): 12px/20px, uppercase,
    // 0.075em, weight 600; $neutral-400 #4d4a42 / $neutral-800 #1a1a1a.
    expect(voiceCss).toContain("letter-spacing: 0.075em;");
    expect(voiceCss).not.toContain("letter-spacing: 0.055em;");
  });

  it("uses the original onboarding button tokens", () => {
    // Original button.container: body(sm, emphasis) 15px/20px weight 550,
    // 8px 16px padding, 8px radius; primary vast-950 #1a1a1a on sand-50
    // #fcfcfb; outline sand-50 with the neutral-200 #eeebe3 hairline.
    expect(voiceCss).toContain("font-size: 15px;");
    expect(voiceCss).toContain("padding: 8px 16px;");
    expect(voiceCss).not.toContain("background: #282823;");
    expect(voiceCss).toContain("background: #1a1a1a;");
    expect(voiceCss).toContain("color: #fcfcfb;");
  });
});
