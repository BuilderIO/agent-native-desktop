import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { DesktopHandoffRequestInput, DesktopHandoffTargetId } from "./desktopHandoff.ts";

describe("desktopHandoff contracts", () => {
  it("accepts scoped catalog slugs and 64-hex digests", () => {
    const decode = Schema.decodeUnknownSync(DesktopHandoffTargetId);
    expect(decode("figcraft")).toBe("figcraft");
    expect(decode("craft-launcher")).toBe("craft-launcher");
    expect(decode("a".repeat(64))).toBe("a".repeat(64));
  });

  it("rejects arbitrary paths, traversal, URLs, and command strings", () => {
    const decode = Schema.decodeUnknownSync(DesktopHandoffTargetId);
    for (const invalid of [
      "",
      "../etc/passwd",
      "/Applications/App.app",
      "figcraft; rm -rf /",
      "https://example.com/mod.json",
      "FigCraft",
      "-leading-dash",
      "trailing-dash-",
      "a/b",
      "a b",
    ]) {
      expect(() => decode(invalid)).toThrow();
    }
  });

  it("validates scoped handoff request inputs", () => {
    const decode = Schema.decodeUnknownSync(DesktopHandoffRequestInput);
    expect(
      decode({
        targetKind: "app",
        targetId: "figcraft",
        action: "install",
      }),
    ).toEqual({
      targetKind: "app",
      targetId: "figcraft",
      action: "install",
    });
    expect(() =>
      decode({
        targetKind: "shell",
        targetId: "figcraft",
        action: "install",
      }),
    ).toThrow();
  });
});
