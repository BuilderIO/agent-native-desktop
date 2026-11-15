import { describe, expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { Header } from "./Header.tsx";

// The current Clips app's Header (templates/clips/desktop/src/app.tsx ~5899)
// takes only mode and onModeChange and never inerts the header: the panel rows
// are the ones that go inert while a recording start is pending. Ours must match,
// so a busy flag must not turn the mode toggle into an inert region.
describe("recorder header", () => {
  it("keeps the mode toggle interactive when a busy flag is passed", () => {
    // @ts-expect-error the current Clips Header takes only mode and onModeChange
    const html = renderToStaticMarkup(<Header mode="screen" onModeChange={() => {}} disabled />);
    expect(html).not.toContain("inert");
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Recording mode"');
  });
});
