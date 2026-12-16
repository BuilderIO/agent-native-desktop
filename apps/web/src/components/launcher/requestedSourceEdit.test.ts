import { expect, it } from "vite-plus/test";
import { matchesRequestedEdit } from "./requestedSourceEdit";

it("requires the whole recorded edit in the managed checkout, including every hunk", () => {
  const fileName = "/managed/web/App.tsx";
  const hunks = "@@ -1 +1 @@\n-old\n+new\n";
  const patch = `diff --git a/web/App.tsx b/web/App.tsx\nindex ${"a".repeat(40)}..${"b".repeat(40)} 100644\n--- a/web/App.tsx\n+++ b/web/App.tsx\n${hunks}`;
  const edit = { fileName, diffStr: `--- ${fileName}\n+++ ${fileName}\n${hunks}` };
  expect(matchesRequestedEdit(edit, "/managed", patch)).toBe(true);
  expect(matchesRequestedEdit(edit, "/other", patch)).toBe(false);
  expect(matchesRequestedEdit(edit, "/managed", patch.replace("+new", "+different"))).toBe(false);
  expect(matchesRequestedEdit(edit, "/managed", patch + "@@ -5 +5 @@\n-a\n+b\n")).toBe(false);
  expect(matchesRequestedEdit({ ...edit, diffStr: patch + patch }, "/managed", patch + patch)).toBe(
    false,
  );
  expect(
    matchesRequestedEdit(
      { ...edit, changes: [{ path: fileName, operation: "delete" }] },
      "/managed",
      patch,
    ),
  ).toBe(false);
});
