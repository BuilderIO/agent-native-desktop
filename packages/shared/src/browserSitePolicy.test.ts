import { describe, expect, it } from "vite-plus/test";

import { policyFor, siteOf, withoutSitePolicy, withSitePolicy } from "./browserSitePolicy.ts";

describe("siteOf", () => {
  it("names the site without www, in lower case and without a trailing dot", () => {
    expect(siteOf("https://WWW.Example.com/cart?x=1")).toBe("example.com");
    expect(siteOf("http://mail.google.com./")).toBe("mail.google.com");
    expect(siteOf("http://localhost:5733/")).toBe("localhost");
  });

  it("has no site for pages that are not websites", () => {
    expect(siteOf("about:blank")).toBeNull();
    expect(siteOf("file:///tmp/a.html")).toBeNull();
    expect(siteOf("not a url")).toBeNull();
    expect(siteOf("")).toBeNull();
  });
});

describe("policyFor", () => {
  it("lets the closest rule win and never lets a bare suffix cover every site", () => {
    expect(policyFor({}, "example.com")).toBe("ask");
    expect(policyFor({ "google.com": "allow" }, "mail.google.com")).toBe("allow");
    expect(
      policyFor({ "google.com": "allow", "mail.google.com": "block" }, "mail.google.com"),
    ).toBe("block");
    expect(policyFor({ com: "allow" }, "example.com")).toBe("ask");
  });
});

describe("withSitePolicy", () => {
  it("stores only what the site would not already inherit", () => {
    expect(withSitePolicy({}, "example.com", "block")).toEqual({ "example.com": "block" });
    expect(withSitePolicy({ "example.com": "block" }, "example.com", "ask")).toEqual({});
    expect(withSitePolicy({ "google.com": "allow" }, "mail.google.com", "allow")).toEqual({
      "google.com": "allow",
    });
    expect(withSitePolicy({ "google.com": "allow" }, "mail.google.com", "ask")).toEqual({
      "google.com": "allow",
      "mail.google.com": "ask",
    });
  });
});

describe("withoutSitePolicy", () => {
  it("drops one site's rule and keeps the others", () => {
    expect(withoutSitePolicy({ "a.com": "allow", "b.com": "block" }, "a.com")).toEqual({
      "b.com": "block",
    });
  });
});
