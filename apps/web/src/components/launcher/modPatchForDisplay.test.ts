import { expect, it } from "vite-plus/test";
import { getDiffLineStat, getRenderablePatch } from "../../lib/diffRendering";
import { resolveDiffReviewPosition } from "../../reviewCommentContext";
import { modPatchForDisplay } from "./modPatchForDisplay";

it("keeps blank context and line numbers across files in a mod review", () => {
  const file = (name: string, blank: string) =>
    [
      "diff --git a/" + name + " b/" + name,
      "--- a/" + name,
      "+++ b/" + name,
      "@@ -1,3 +1,3 @@",
      "-old first",
      "+new first",
      blank,
      "-old last",
      "+new last",
      "",
    ].join("\n");
  const original = file("a.ts", "") + "\n" + file("b.ts", " ");
  const standard = file("a.ts", " ") + "\n" + file("b.ts", " ");
  expect(modPatchForDisplay(standard)).toBe(standard);
  expect(modPatchForDisplay(original)).toBe(standard);
  const parsed = getRenderablePatch(modPatchForDisplay(original), "mod-review");
  if (parsed?.kind !== "files") throw new Error("Expected a file review");
  expect(parsed.files).toHaveLength(2);
  expect(getDiffLineStat(parsed.files)).toEqual({ additions: 4, deletions: 4 });
  for (const diff of parsed.files) {
    expect(resolveDiffReviewPosition(diff, 2, "additions")).toMatchObject({ kind: "context" });
    expect(resolveDiffReviewPosition(diff, 3, "additions")).toEqual({ kind: "added", newLine: 3 });
    expect(resolveDiffReviewPosition(diff, 3, "deletions")).toEqual({
      kind: "deleted",
      oldLine: 3,
    });
  }
});

it("only marks empty context inside complete hunks", () => {
  const first = "@@ -1 +1,2 @@ title\n\n+\n";
  const last = "@@ -8,2 +9 @@\n-\n\n";
  const marker = "\\ No newline at end of file\n";
  expect(modPatchForDisplay(first + last + marker)).toBe(
    "@@ -1 +1,2 @@ title\n \n+\n@@ -8,2 +9 @@\n-\n \n" + marker,
  );
  const truncated = first + last.slice(0, -1);
  expect(modPatchForDisplay(truncated)).toBe(truncated);
});
