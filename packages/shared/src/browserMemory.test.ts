import { describe, expect, it } from "vite-plus/test";

import { browserMemoryEntryOf } from "./browserMemory.ts";

describe("browserMemoryEntryOf", () => {
  it("keeps the address and title, and drops the query and fragment", () => {
    expect(
      browserMemoryEntryOf("https://www.Example.com/docs/a?token=abc&q=secret#frag", "  Docs  "),
    ).toEqual({ url: "https://www.example.com/docs/a", site: "example.com", title: "Docs" });
  });

  it("keeps nothing for pages on this machine, its network, or that are not websites", () => {
    for (const url of [
      "http://localhost:5733/",
      "http://127.0.0.1:3000/x",
      "http://[::1]/",
      "http://printer.local/",
      "about:blank",
      "file:///tmp/a.html",
      "not a url",
    ]) {
      expect(browserMemoryEntryOf(url, "x")).toBeNull();
    }
  });

  it("keeps nothing for an address that embeds a login", () => {
    expect(browserMemoryEntryOf("https://user:pass@example.com/", "x")).toBeNull();
  });

  it("caps a long title", () => {
    expect(browserMemoryEntryOf("https://example.com/", "a".repeat(500))?.title).toHaveLength(200);
  });
});
