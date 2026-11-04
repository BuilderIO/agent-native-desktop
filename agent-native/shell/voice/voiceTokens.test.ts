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
});
