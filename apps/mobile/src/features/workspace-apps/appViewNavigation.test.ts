import { describe, expect, it } from "vite-plus/test";
import {
  allowsAppViewNavigation,
  decideAppViewRequest,
  isWorkspaceDocumentLoadEnd,
  WORKSPACE_APP_ORIGIN_WHITELIST,
} from "./appViewNavigation";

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

describe("external request decisions", () => {
  const base = { baseUrl: app, canOpenExternal: true };

  it("never shows the other-site notice for child frames or automatic requests", () => {
    for (const url of ["https://example.test/ad", "data:text/html,x", "blob:https://x.test/1"]) {
      expect(decideAppViewRequest({ ...base, url, isTopFrame: false })).toBe("block");
      expect(
        decideAppViewRequest({ ...base, url, isTopFrame: false, navigationType: "click" }),
      ).toBe("block");
      expect(
        decideAppViewRequest({ ...base, url, isTopFrame: true, navigationType: "other" }),
      ).toBe("block");
    }
  });

  it("opens a tapped external link in the system browser", () => {
    expect(
      decideAppViewRequest({
        ...base,
        url: "https://example.test/",
        isTopFrame: true,
        navigationType: "click",
      }),
    ).toBe("open-external");
  });

  it("reserves the notice for a tapped link nothing can open", () => {
    expect(
      decideAppViewRequest({
        ...base,
        url: "sms:555",
        isTopFrame: true,
        navigationType: "click",
      }),
    ).toBe("notice");
    expect(
      decideAppViewRequest({
        ...base,
        canOpenExternal: false,
        url: "https://example.test/",
        isTopFrame: true,
        navigationType: "click",
      }),
    ).toBe("block");
  });

  it("starts Merge GitHub consent in the browser that receives the callback", () => {
    const baseUrl = "https://labs.agent-native.com/merge-2";
    const start =
      "/_agent-native/connections/oauth/github/start?appId=merge-2&scope=user&return=%2F";
    const request = { baseUrl, url: baseUrl + start, canOpenExternal: true, isTopFrame: true };
    expect(decideAppViewRequest({ ...request, navigationType: "click" })).toBe("open-external");
    expect(decideAppViewRequest({ ...request, navigationType: "other" })).toBe("open-external");
    expect(decideAppViewRequest({ ...request, isTopFrame: false })).toBe("block");
    expect(decideAppViewRequest({ ...request, canOpenExternal: false })).toBe("block");
    expect(
      decideAppViewRequest({ ...request, url: request.url.replace("/start?", "/callback?") }),
    ).toBe("allow");
    expect(decideAppViewRequest({ ...request, url: "https://other.test" + start })).toBe("block");
  });

  it("allows same-origin requests", () => {
    expect(decideAppViewRequest({ ...base, url: app + "/home", isTopFrame: true })).toBe("allow");
  });
});

describe("workspace document load completion", () => {
  it("settles a real iOS finish while the WebView still reports loading", () => {
    expect(isWorkspaceDocumentLoadEnd({ loading: true }, true)).toBe(true);
  });

  it("ignores iOS history events during document loading", () => {
    expect(isWorkspaceDocumentLoadEnd({ loading: true, navigationType: "other" }, true)).toBe(
      false,
    );
    expect(isWorkspaceDocumentLoadEnd({ loading: false, navigationType: "other" }, true)).toBe(
      true,
    );
  });
});
