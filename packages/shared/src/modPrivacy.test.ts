import { describe, expect, it } from "@effect/vitest";

import { scanModText, scanPatchPrivacy } from "./modPrivacy.ts";

const patch = (file: string, ...added: string[]) =>
  [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,2 +10,${added.length + 1} @@`,
    " context",
    ...added.map((line) => `+${line}`),
  ].join("\n");

describe("scanPatchPrivacy", () => {
  it("blocks secrets with file and line but never returns the value", () => {
    const secret = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
    const report = scanPatchPrivacy(
      patch("apps/web/src/a.ts", "const x = 1;", `const t = "${secret}";`),
    );
    expect(report.blocking).toEqual([
      { kind: "secret-token", file: "apps/web/src/a.ts", line: 12 },
    ]);
    expect(JSON.stringify(report)).not.toContain(secret);
  });

  it("blocks private keys and credential assignments", () => {
    const report = scanPatchPrivacy(
      patch("a.ts", "-----BEGIN RSA PRIVATE KEY-----", 'const password = "hunter2hunter2";'),
    );
    expect(report.blocking.map((f) => f.kind).sort()).toEqual(["password-value", "private-key"]);
  });

  it("only scans added lines", () => {
    const text = [
      "diff --git a/a.ts b/a.ts",
      "@@ -1,1 +1,1 @@",
      '-const t = "sk-ant-aaaaaaaaaaaaaaaaaaaaaaaaaaaa";',
      "+const t = 1;",
    ].join("\n");
    expect(scanPatchPrivacy(text)).toEqual({ blocking: [], warnings: [] });
  });

  it("warns about emails, personal paths, outside links and env files", () => {
    const report = scanPatchPrivacy(
      patch(
        ".env.local",
        "// ask me@example.org",
        "const p = '/Users/someone/code';",
        "fetch('https://api.vendor.dev/x'); fetch('http://localhost:3000');",
      ),
    );
    expect(report.blocking).toEqual([]);
    expect(report.warnings.map((f) => f.kind).sort()).toEqual([
      "email-address",
      "env-file",
      "personal-path",
      "web-address",
    ]);
  });
});

describe("scanModText", () => {
  it("scans prose a sender wrote", () => {
    expect(scanModText("call me at me@corp.io").warnings).toEqual([
      { kind: "email-address", file: "", line: 1 },
    ]);
  });
});
