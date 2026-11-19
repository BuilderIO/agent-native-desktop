import { describe, expect, it } from "vite-plus/test";
import { allowsAppViewNavigation, WORKSPACE_APP_ORIGIN_WHITELIST } from "./appViewNavigation";

const app = "https://labs.agent-native.com/mail-2";

describe("hosted app navigation", () => {
  it("passes inline documents through the scheme prefilter without a wildcard", () => {
    expect(WORKSPACE_APP_ORIGIN_WHITELIST).toContain("about:srcdoc");
    expect(WORKSPACE_APP_ORIGIN_WHITELIST).not.toContain("*");
  });
  it("allows inline message bodies without opening them as the top document", () => {
    expect(allowsAppViewNavigation("about:srcdoc", app, false)).toBe(true);
    expect(allowsAppViewNavigation("about:srcdoc#details", app, false)).toBe(true);
    expect(allowsAppViewNavigation("about:srcdoc", app, true)).toBe(false);
    expect(allowsAppViewNavigation("about:srcdoc", app)).toBe(false);
  });

  it("retains same-origin navigation and rejects lookalike hosts and executable URLs", () => {
    expect(allowsAppViewNavigation("about:blank", app, true)).toBe(true);
    expect(allowsAppViewNavigation(app + "/home", app, true)).toBe(true);
    for (const url of [
      "https://labs.agent-native.com.example.test/mail-2",
      "https://labs.agent-native.com@example.test/mail-2",
      "https://example.test/",
      "javascript:alert(1)",
      "blob:https://labs.agent-native.com/local-document",
      "file:///private/example",
      "about:srcdoc-other",
      "not a URL",
    ])
      expect(allowsAppViewNavigation(url, app, false)).toBe(false);
  });
});
