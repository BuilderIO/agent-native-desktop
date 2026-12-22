// oxlint-disable effecttsgo/node-builtin-import -- Reads the shipped Univer patches from the repository.
import {
  editorSourceById,
  editorSourceSpecs,
  isPnpmEditorSource,
  univerEditorSpec,
} from "@agent-native/shell/editorSources";
import { packageForPatch } from "@agent-native/shell/sourcePackages";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { validEditorPatch } from "./EditorSourceEditions.ts";

const root = NodePath.resolve(import.meta.dirname, "../../../../agent-native/upstream/mods/univer");
const read = (...parts: string[]) => NodeFS.readFileSync(NodePath.join(root, ...parts), "utf8");
function additionalPatch(sha256: string) {
  const packaged = packageForPatch(univerEditorSpec.id, sha256);
  return packaged ? read(packaged.id, "changes.patch") : read("reviewed", `${sha256}.patch`);
}
const allPatches = () =>
  [
    read("001-local.patch"),
    read("reviewed", `${univerEditorSpec.revision}.patch`),
    ...(univerEditorSpec.additionalReviewedPatches ?? []).map(({ sha256 }) =>
      additionalPatch(sha256),
    ),
  ].join("\n");

describe("Univer source edition", () => {
  it("is registered in the Store editor sources", () => {
    expect(editorSourceById("univer")).toBe(univerEditorSpec);
    expect(editorSourceSpecs.some((spec) => spec.id === "univer")).toBe(true);
  });

  it("pins a build that only needs the examples workspace and writes to dist", () => {
    expect(isPnpmEditorSource(univerEditorSpec)).toBe(true);
    expect(univerEditorSpec.installFilters).toEqual(["univer-examples..."]);
    expect(univerEditorSpec.workspacePrereqs.map((prereq) => prereq.script)).toEqual([
      "prepare",
      "prepare",
    ]);
    expect(univerEditorSpec.build.program).toBe("pnpm");
    expect(univerEditorSpec.distDir).toBe("dist");
    expect(univerEditorSpec.sparseRules).toBeUndefined();
    expect(univerEditorSpec.revision).toMatch(/^[a-f0-9]{40}$/);
  });

  it("keeps the PostHog build exactly as it was", () => {
    const posthog = editorSourceById("posthog");
    if (!posthog || posthog.kind !== "pnpm-esbuild") throw new Error("PostHog spec is missing.");
    expect(posthog.installFilters).toEqual(["@posthog/frontend..."]);
    expect(posthog.build).toEqual({ program: "node", args: ["build.mjs"] });
    expect(posthog.distDir).toBe("dist");
    expect(posthog.workspacePrereqs).toHaveLength(2);
  });

  it("ships a base patch and reviewed mods that pass validation and match their digests", () => {
    const base = read("001-local.patch");
    expect(validEditorPatch(univerEditorSpec, base, "base")).toBe(true);

    const ask = read("reviewed", `${univerEditorSpec.revision}.patch`);
    expect(NodeCrypto.hash("sha256", ask)).toBe(univerEditorSpec.reviewedPatchSha256);
    expect(validEditorPatch(univerEditorSpec, ask)).toBe(true);

    for (const { sha256 } of univerEditorSpec.additionalReviewedPatches ?? []) {
      const text = additionalPatch(sha256);
      expect(NodeCrypto.hash("sha256", text)).toBe(sha256);
      expect(validEditorPatch(univerEditorSpec, text)).toBe(true);
    }
  });

  it("loads Keep latest alongside the other range mods through independent entries", () => {
    const ids = [
      ["univer-keep-latest", "keep-latest", "univer-keep-latest"],
      ["univer-quick-pivot", "quick-pivot", "univer-quick-pivot"],
      ["univer-compare-sheets", "compare-sheets", "compare-sheets"],
      ["univer-highlight-duplicates", "highlight-duplicates", "sheets.highlight-duplicates"],
    ] as const;
    const paths = new Set<string>();
    for (const [mod, entry, id] of ids) {
      const patch = read(mod, "changes.patch");
      expect(patch).toContain("'univer-ready'");
      expect(patch).toContain("'" + id + "'");
      expect(patch).toContain("+++ b/examples/src/mods/" + entry + ".ts");
      for (const [, path] of patch.matchAll(/^\+\+\+ b\/(.+)$/gm)) {
        expect(paths.has(path!)).toBe(false);
        paths.add(path!);
      }
    }
  });

  it("never reaches a server", () => {
    expect(allPatches()).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|https?:\/\//);
  });

  it("limits the formula helper to a yes or no about the one cell it would write to", () => {
    const formulas = read(
      "reviewed",
      `${univerEditorSpec.additionalReviewedPatches![0]!.sha256}.patch`,
    );
    expect(formulas).not.toMatch(/getValues|getDisplayValues|getFormulas|getDisplayValue\(/);
    expect(formulas).toContain("getCellData()");
  });

  describe("release regressions", () => {
    const ask = () => read("reviewed", `${univerEditorSpec.revision}.patch`);
    const formulas = () =>
      read("reviewed", `${univerEditorSpec.additionalReviewedPatches![0]!.sha256}.patch`);

    it("never overwrites: the helper checks room and the target again right before writing", () => {
      const text = formulas();
      expect(text).toMatch(/getMaxRows\(\)/);
      expect(text).toMatch(/isPartOfMerge\(\)/);
      expect(text).toMatch(/cell\.v !== undefined && cell\.v !== null && cell\.v !== ''/);
      expect(text).toMatch(/const place = sync\(false\);\n\+\s+if \(!place\.ok/);
      expect(text).toContain("insert.disabled = true;");
      expect(text).not.toMatch(/VLOOKUP|INDEX\(\{range\}/);
    });

    it("keeps unsaved edits and retries, on one open connection, saving at once when hidden", () => {
      const base = read("001-local.patch");
      expect(base).toContain("RETRY_MS");
      expect(base).toContain("dirty = true;");
      expect(base).toContain("visibilitychange");
      expect(base).toContain("ready ? put(ready, data, expected)");
    });

    it("never lets a stale window overwrite another window's save", () => {
      const base = read("001-local.patch");
      expect(base).toContain("class StaleSheetError");
      expect(base).toContain("!== expected");
      expect(base).toContain("transaction.abort()");
      expect(base).toContain("univer-local-sheet");
      expect(base).toContain("setEditable(false)");
      expect(base).toContain("changed in another window");
    });

    it("fails closed on a damaged or unreadable saved sheet and says which", () => {
      const base = read("001-local.patch");
      expect(base).toContain("StoredSheetError('damaged'");
      expect(base).toContain("StoredSheetError('unreadable'");
      expect(base).toContain("isWorkbookData(value)");
      expect(base).toMatch(/const stored = await loadWorkbook\(\);/);
      expect(base).not.toContain("let readable");
      expect(base).toContain("setAttribute('role', 'alert')");
    });

    it("gives the ask dialog a pending guard, timeouts, cleanup and an origin check", () => {
      const text = ask();
      expect(text).toContain("RESULT_TIMEOUT_MS");
      expect(text).toContain("REPLY_TIMEOUT_MS");
      expect(text).toContain("ancestorOrigins");
      expect(text).toContain("pending?.stop()");
      expect(text).toContain("escapeCell");
      expect(text).toMatch(/more than can be shared at once/);
    });

    it("keeps the tools bar below the sheet so it cannot cover tabs or zoom", () => {
      const base = read("001-local.patch");
      expect(base).toContain('<footer id="local-bar">');
      expect(base).not.toMatch(/#local-(tools|status) \{\n\+\s+position: fixed/);
    });

    it("ships unit specs for every guard", () => {
      const all = allPatches();
      for (const spec of [
        "store.spec.ts",
        "autosave.spec.ts",
        "selection.spec.ts",
        "bridge.spec.ts",
        "place.spec.ts",
        "audit.spec.ts",
        "unpivot.spec.ts",
        "matchNames.spec.ts",
      ]) {
        expect(all).toContain(spec);
      }
    });
  });
});
