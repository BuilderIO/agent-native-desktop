import { describe, expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { BottomHint } from "./BottomHint.tsx";

// Current Clips app BottomHint (app.tsx 6664): role=note, the mic icon, the label and the
// shortcut keycaps, aria "Press {shortcut} to dictate".
describe("dictate bottom hint", () => {
  it("renders the note with the label and the shortcut keycap", () => {
    const html = renderToStaticMarkup(<BottomHint label="Dictate" shortcut="Fn" />);
    expect(html).toContain("bottom-btn bottom-btn-hint");
    expect(html).toContain('role="note"');
    expect(html).toContain('aria-label="Press Fn to dictate"');
    expect(html).toContain("Dictate");
    expect(html).toContain("Fn");
  });
});
