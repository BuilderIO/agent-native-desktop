import { describe, expect, it } from "vite-plus/test";
import { appUrlOverrideGuardActive, parseAppUrlOverrides } from "./appUrlOverrides";

describe("app URL overrides", () => {
  it("accepts canonical loopback URLs and activates the raw guard", () => {
    expect(parseAppUrlOverrides("mail=http://127.0.0.1:3000").get("mail")).toBe(
      "http://127.0.0.1:3000/",
    );
    expect(appUrlOverrideGuardActive("invalid")).toBe(true);
  });
  it.each([
    "mail=https://user:pass@localhost:3000",
    "mail=ftp://localhost:3000",
    "Mail=http://localhost:3000",
    "mail =http://localhost:3000",
    "unknown=http://localhost:3000",
  ])("rejects %s", (value) => expect(() => parseAppUrlOverrides(value)).toThrow());
});
