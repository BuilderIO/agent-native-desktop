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
