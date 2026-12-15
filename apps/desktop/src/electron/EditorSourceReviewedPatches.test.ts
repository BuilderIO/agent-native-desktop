// @effect-diagnostics nodeBuiltinImport:off -- Reads the shipped reviewed patches from the repository.
import { editorSourceSpecs } from "@agent-native/shell/editorSources";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { editorModsName, validEditorPatch } from "./EditorSourceEditions.ts";

const mods = NodePath.resolve(import.meta.dirname, "../../../../agent-native/mods");

it.each(editorSourceSpecs.filter((entry) => entry.reviewedPatchSha256))(
  "$id: the shipped reviewed patch matches its pinned digest and stays inside the editable roots",
  (spec) => {
    const file = NodePath.join(mods, editorModsName(spec.id), "reviewed", `${spec.revision}.patch`);
    const text = NodeFS.readFileSync(file, "utf8");

    expect(NodeCrypto.hash("sha256", text)).toBe(spec.reviewedPatchSha256);
    expect(validEditorPatch(spec, text)).toBe(true);

    for (const { sha256 } of spec.additionalReviewedPatches ?? []) {
      const extra = NodeFS.readFileSync(
        NodePath.join(NodePath.dirname(file), sha256 + ".patch"),
        "utf8",
      );
      expect(NodeCrypto.hash("sha256", extra)).toBe(sha256);
      expect(validEditorPatch(spec, extra)).toBe(true);
    }
  },
);
