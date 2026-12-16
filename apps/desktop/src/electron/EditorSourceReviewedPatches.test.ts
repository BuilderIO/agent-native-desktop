// @effect-diagnostics nodeBuiltinImport:off -- Reads the shipped reviewed patches from the repository.
import { packageForPatch } from "@agent-native/shell/sourcePackages";
import { editorSourceSpecs } from "@agent-native/shell/editorSources";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { editorModsName, validEditorPatch } from "./EditorSourceEditions.ts";

const mods = NodePath.resolve(import.meta.dirname, "../../../../agent-native/mods");

it.each(editorSourceSpecs.filter((entry) => entry.reviewedPatchSha256))(
  "$id: shipped base and reviewed patches pass validation and reviewed digests match",
  (spec) => {
    const root = NodePath.join(mods, editorModsName(spec.id));
    for (const name of NodeFS.readdirSync(root)) {
      if (!name.endsWith(".patch")) continue;
      const base = NodeFS.readFileSync(NodePath.join(root, name), "utf8");
      expect(validEditorPatch(spec, base, "base"), name).toBe(true);
    }

    const file = NodePath.join(
      root,
      packageForPatch(spec.id, spec.reviewedPatchSha256!)!.id,
      "changes.patch",
    );
    const text = NodeFS.readFileSync(file, "utf8");

    expect(NodeCrypto.hash("sha256", text)).toBe(spec.reviewedPatchSha256);
    expect(validEditorPatch(spec, text)).toBe(true);

    for (const { sha256 } of spec.additionalReviewedPatches ?? []) {
      const extra = NodeFS.readFileSync(
        NodePath.join(root, packageForPatch(spec.id, sha256)!.id, "changes.patch"),
        "utf8",
      );
      expect(NodeCrypto.hash("sha256", extra)).toBe(sha256);
      expect(validEditorPatch(spec, extra)).toBe(true);
    }
  },
);
