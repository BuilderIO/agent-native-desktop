import { describe, expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { LocalRecordingModeBanner } from "./LocalRecordingModeBanner.tsx";

// Current Clips app LocalRecordingModeBanner + localRecordingModeLabel (app.tsx 5768-5788).
describe("local recording mode banner", () => {
  it("names the composed mode and says Clips saves locally and skips upload", () => {
    const html = renderToStaticMarkup(<LocalRecordingModeBanner mode="composed" />);
    expect(html).toContain("local-recording-banner");
    expect(html).toContain(
      "Local composed video is on. Clips will save to Movies/Clips and skip upload.",
    );
  });

  it("names the separate-files mode", () => {
    const html = renderToStaticMarkup(<LocalRecordingModeBanner mode="separate" />);
    expect(html).toContain(
      "Local desktop + camera files is on. Clips will save to Movies/Clips and skip upload.",
    );
  });
});
