import { describe, expect, it } from "vite-plus/test";

import { linkGoesToBrowser } from "./browserLinks";

describe("linkGoesToBrowser", () => {
  it("takes web pages when the browser is on", () => {
    expect(linkGoesToBrowser("https://example.com/a?b=1", true)).toBe(true);
    expect(linkGoesToBrowser("HTTP://example.com", true)).toBe(true);
  });

  it("leaves every link alone when the browser is off", () => {
    expect(linkGoesToBrowser("https://example.com/", false)).toBe(false);
  });

  it("leaves files and other schemes to their own routes", () => {
    for (const url of [
      "file:///tmp/a.html",
      "mailto:a@example.com",
      "javascript:alert(1)",
      "about:blank",
    ]) {
      expect(linkGoesToBrowser(url, true)).toBe(false);
    }
  });
});
