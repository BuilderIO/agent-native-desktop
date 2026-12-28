import { describe, expect, it } from "vite-plus/test";

import { affineExport, affineHeaders, affineOrigin, affineRequest } from "./AffineSource.ts";

describe("AFFiNE tab", () => {
  it("loads only its own origin, read only", () => {
    expect(affineRequest(new URL(`${affineOrigin}/workspace/a/b`), "GET")).toBe(true);
    expect(affineRequest(new URL(`${affineOrigin}/graphql`), "POST")).toBe(false);
    expect(affineRequest(new URL("https://app.affine.pro/"), "GET")).toBe(false);
    expect(affineRequest(new URL("https://user@affine.invalid/"), "GET")).toBe(false);
  });

  it("saves only files the app itself produced", () => {
    const own = `blob:${affineOrigin}/1`;
    expect(affineExport(own, "Demo (Markdown).zip")).toBe(true);
    expect(affineExport(own, "run.command")).toBe(false);
    expect(affineExport("blob:https://other.invalid/1", "a.zip")).toBe(false);
  });

  it("allows eval but no inline script", () => {
    const script = affineHeaders["Content-Security-Policy"]
      .split("; ")
      .find((part) => part.startsWith("script-src"));
    expect(script).toContain("'unsafe-eval'");
    expect(script).not.toContain("'unsafe-inline'");
  });
});
