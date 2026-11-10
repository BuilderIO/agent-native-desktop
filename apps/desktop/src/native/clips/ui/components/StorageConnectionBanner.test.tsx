import { describe, expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { StorageConnectionBanner } from "./StorageConnectionBanner.tsx";

// The source's StorageConnectionBanner (app.tsx 5690) + help text (499), with the host named.
describe("storage connection banner", () => {
  it("renders the title, the source help text and a Connect action", () => {
    const html = renderToStaticMarkup(<StorageConnectionBanner onConnect={() => {}} />);
    expect(html).toContain("storage-flow-banner");
    expect(html).toContain("Connect storage to upload your clips");
    // Source app.tsx:500 verbatim: this sentence is about the product's storage, not the macOS app row, so it keeps
    // the product name the rest of this app's copy uses. (The Agent-Native rename stays in the permission copy.)
    expect(html).toContain(
      "Clips is 100% free and open source, so you need to hook up a way to store your clips.",
    );
    expect(html).not.toContain("Agent-Native is 100% free");
    expect(html).toContain("storage-flow-connect");
    expect(html).toContain("Connect");
  });
});
