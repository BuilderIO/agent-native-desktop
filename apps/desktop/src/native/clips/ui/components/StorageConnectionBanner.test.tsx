import { describe, expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { StorageConnectionBanner } from "./StorageConnectionBanner.tsx";

// Current Clips app StorageConnectionBanner (app.tsx 5690) + STORAGE_SETUP_HELP_TEXT (499).
describe("storage connection banner", () => {
  it("renders the title, the source help text and a Connect action", () => {
    const html = renderToStaticMarkup(<StorageConnectionBanner onConnect={() => {}} />);
    expect(html).toContain("storage-flow-banner");
    expect(html).toContain("Connect storage to upload your clips");
    expect(html).toContain(
      "Clips is 100% free and open source, so you need to hook up a way to store your clips.",
    );
    expect(html).toContain("storage-flow-connect");
    expect(html).toContain("Connect");
  });
});
