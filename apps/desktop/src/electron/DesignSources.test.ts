// oxlint-disable effecttsgo/node-builtin-import -- Read the same patches that Desktop bundles.
import { editorSourceById } from "@agent-native/shell/editorSources";
import { packageForPatch } from "@agent-native/shell/sourcePackages";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { validEditorPatch } from "./EditorSourceEditions.ts";

const change = (path: string) =>
  [
    "diff --git a/" + path + " b/" + path,
    "--- a/" + path,
    "+++ b/" + path,
    "@@ -1 +1 @@",
    "-before",
    "+after",
    "",
  ].join("\n");

it.each(["openpencil", "opendesign", "openslide", "presenton"])(
  "ships a pinned source build and reversible comment mod for %s",
  (id) => {
    const spec = editorSourceById(id)!;
    expect(spec.reviewedPatchSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(spec.revision).toMatch(/^[a-f0-9]{40}$/);
    const root = NodePath.resolve(
      import.meta.dirname,
      "../../../../agent-native/upstream/mods",
      id,
    );
    const read = (file: string) => NodeFS.readFileSync(NodePath.join(root, file), "utf8");
    const mod = packageForPatch(id, spec.reviewedPatchSha256!);
    expect(mod?.manifest.defaultOn).toBe(false);
    expect(read("001-local.patch")).toContain("diff --git");
    const text = read(mod!.id + "/changes.patch");
    if (id === "presenton") {
      expect(read("001-local.patch")).toContain("agent-native:editor");
      expect(read("001-local.patch")).toContain('+import "./.next-build/types/routes.d.ts";');
      expect(validEditorPatch(spec, change("servers/nextjs/next-env.d.ts"))).toBe(false);
      expect(text).toContain("editorBridge.sendMention(");
    } else {
      expect(text).toContain("agent-native:editor");
    }
    expect(read("SOURCE.md")).toContain(spec.revision);
    expect(read("LICENSE").length).toBeGreaterThan(500);
    expect(validEditorPatch(spec, change("servers/nextjs/app/api/projects/route.ts"))).toBe(false);
    expect(validEditorPatch(spec, change("servers/nextjs/lib/desktop-auth.ts"))).toBe(false);
    if (id === "openpencil") {
      const additions = (read("001-local.patch") + text)
        .split("\n")
        .filter((line) => line.startsWith("+"))
        .join("\n");
      expect(additions).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|https?:\/\//);
    }
    expect(validEditorPatch(spec, change("package.json"))).toBe(false);
    expect(validEditorPatch(spec, change("apps/daemon/src/server.ts"))).toBe(false);
    expect(validEditorPatch(spec, change("vite/automation.ts"))).toBe(false);
    expect(validEditorPatch(spec, change("src/App.vue"))).toBe(id === "openpencil");
  },
);

it.each([
  ["opendesign", "opendesign-check-tap-targets"],
  ["presenton", "presenton-flag-overflow"],
])("keeps the optional %s layout check separate from feedback", (id, modId) => {
  const spec = editorSourceById(id)!;
  const check = spec.additionalReviewedPatches?.find(
    ({ sha256 }) => packageForPatch(id, sha256)?.id === modId,
  );
  expect(check?.sha256).toBeDefined();
  expect(check?.sha256).not.toBe(spec.reviewedPatchSha256);
  const mod = packageForPatch(id, check!.sha256)!;
  expect(mod.manifest.defaultOn).toBe(false);
  expect(mod.manifest.base).toBe(spec.revision);
  const path = NodePath.resolve(
    import.meta.dirname,
    "../../../../agent-native/upstream/mods",
    id,
    modId,
    "changes.patch",
  );
  expect(validEditorPatch(spec, NodeFS.readFileSync(path, "utf8"))).toBe(true);
});
