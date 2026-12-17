// @effect-diagnostics nodeBuiltinImport:off -- Reads the shipped reviewed patches from the repository.
import { packageForPatch } from "@agent-native/shell/sourcePackages";
import { editorSourceSpecs } from "@agent-native/shell/editorSources";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import {
  createEditorSourceEditions,
  editorModsName,
  validEditorPatch,
} from "./EditorSourceEditions.ts";

const mods = NodePath.resolve(import.meta.dirname, "../../../../agent-native/mods");

it.each(editorSourceSpecs.filter((entry) => entry.reviewedPatchSha256))(
  "$id: shipped base and reviewed patches pass validation and reviewed digests match",
  async (spec) => {
    const root = NodePath.join(mods, editorModsName(spec.id));
    for (const name of NodeFS.readdirSync(root)) {
      if (!name.endsWith(".patch")) continue;
      const base = NodeFS.readFileSync(NodePath.join(root, name), "utf8");
      expect(validEditorPatch(spec, base, "base"), name).toBe(true);
    }

    const primary = spec.reviewedPatchSha256!;
    expect(packageForPatch(spec.id, primary)?.manifest.base).toBe(spec.revision);

    // Additional reviewed patches can ship before their package is registered.
    using tmp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "reviewed-patches-"));
    const editions = createEditorSourceEditions(tmp.path, { basePatchesDir: () => root });
    const extras = spec.additionalReviewedPatches ?? [];
    for (const digest of [primary, ...extras.map((patch) => patch.sha256)]) {
      const patch = await editions.batchPatch(spec.id, digest);
      if (!patch) throw new Error(`Missing or invalid reviewed patch for ${spec.id}: ${digest}`);
      expect(NodeCrypto.hash("sha256", patch.text)).toBe(digest);
      expect(validEditorPatch(spec, patch.text)).toBe(true);
    }
  },
);

function hunksByFile(patch: string) {
  const files = new Map<string, { start: number; end: number; added: string }[]>();
  for (const section of patch.split(/^(?=diff --git )/m)) {
    const file = /^diff --git a\/(\S+)/.exec(section)?.[1];
    if (!file) continue;
    files.set(
      file,
      section
        .split(/^(?=@@ )/m)
        .slice(1)
        .map((hunk) => {
          const [, start, length = "1"] = /^@@ -(\d+)(?:,(\d+))?/.exec(hunk)!;
          const added = hunk
            .split("\n")
            .filter((line) => line.startsWith("+"))
            .join("\n");
          return { start: +start!, end: +start! + +length, added };
        }),
    );
  }
  return files;
}

it("excalidraw: Code window keeps its own colors under Fixed Dark Mode in either install order", () => {
  const read = (id: string) =>
    NodeFS.readFileSync(NodePath.join(mods, "excalidraw", id, "changes.patch"), "utf8");
  const code = hunksByFile(read("excalidraw-code"));
  const dark = hunksByFile(read("excalidraw-dark"));

  // Separate base ranges let each patch apply before or after the other.
  for (const [file, darkHunks] of dark) {
    for (const a of code.get(file) ?? []) {
      for (const b of darkHunks) {
        expect(a.end < b.start || b.end < a.start, `${file} hunks overlap`).toBe(true);
      }
    }
  }

  // The dark theme inverts the whole board, so the code window must be counter-filtered
  // like photos on the canvas, in SVG export and in the text editor.
  const added = (file: string) =>
    (code.get(`packages/excalidraw/${file}`) ?? []).map((hunk) => hunk.added).join("\n");
  expect(added("renderer/renderElement.ts")).toMatch(/\|\|\n\+\s*!!getCodeWindowMeta\(element\)\)/);
  expect(
    added("renderer/staticSvgScene.ts").match(
      /exportWithDarkMode\) \{\n\+\s*node\.setAttribute\("filter", IMAGE_INVERT_FILTER\)/g,
    ),
  ).toHaveLength(2);
  expect(added("element/textWysiwyg.tsx")).toMatch(
    /filter: getCodeWindowMeta\(updatedTextElement\)\n\+\s*\? "none"/,
  );
});
