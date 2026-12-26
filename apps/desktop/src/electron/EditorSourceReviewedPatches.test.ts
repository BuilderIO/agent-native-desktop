// oxlint-disable effecttsgo/node-builtin-import -- Reads the shipped reviewed patches from the repository.
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import {
  desktopSourcePackages,
  packageForPatch,
  sourcePackages,
} from "@agent-native/shell/sourcePackages";
import {
  editorSourceSpecs,
  photoCraftCommentsSha256,
  withPackagedPreviousIds,
  type EditorSourceSpec,
} from "@agent-native/shell/editorSources";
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

const mods = NodePath.resolve(import.meta.dirname, "../../../../agent-native/upstream/mods");

it("keeps the FilmCraft save prompt's download code exclusive to the bundled patch", () => {
  const spec = editorSourceSpecs.find((entry) => entry.id === "filmcraft")!;
  const patch = NodeFS.readFileSync(
    NodePath.join(mods, "filmcraft/003-await-save-before-replace.patch"),
    "utf8",
  );
  const files = patch.split(/(?=^diff --git )/m);
  for (const path of [
    "apps/filmcraft-web/src/download_pacing.rs",
    "apps/filmcraft-web/src/fs.rs",
    "apps/filmcraft-web/tests/it/download_pacing.rs",
  ]) {
    const part = files.find((file) => file.startsWith(`diff --git a/${path} b/${path}\n`))!;
    expect(validEditorPatch(spec, part, "base"), path).toBe(true);
    expect(validEditorPatch(spec, part), path).toBe(false);
    expect(validEditorPatch(spec, part.replaceAll(path, path + ".rs"), "base"), path).toBe(false);
  }
});

it.each(["deckcraft", "gridcraft", "lightcraft"])(
  "%s keeps bundled patch exceptions out of mods",
  (id) => {
    const spec = editorSourceSpecs.find((entry) => entry.id === id)!;
    for (const file of spec.baseOnlyPaths ?? []) {
      const part = `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-before\n+after\n`;
      expect(validEditorPatch(spec, part, "base"), file).toBe(true);
      expect(validEditorPatch(spec, part), file).toBe(false);
      expect(validEditorPatch(spec, part.replaceAll(file, file.toUpperCase()), "base"), file).toBe(
        false,
      );
    }
  },
);

it.each(editorSourceSpecs.filter((entry) => entry.reviewedPatchSha256))(
  "$id: shipped base and reviewed patches pass validation and reviewed digests match",
  async (spec) => {
    const root = NodePath.join(mods, editorModsName(spec.id));
    for (const name of NodeFS.readdirSync(root)) {
      if (!name.endsWith(".patch")) continue;
      const base = NodeFS.readFileSync(NodePath.join(root, name), "utf8");
      expect(validEditorPatch(spec, base, "base"), name).toBe(true);
      if (spec.id === "photocraft" && name === "001-native.patch") {
        expect(NodeCrypto.hash("sha256", base)).toBe(photoCraftCommentsSha256);
      }
    }

    const primary = spec.reviewedPatchSha256!;
    // Univer ships its primary patch directly under the pinned revision.
    if (spec.id === "univer") {
      const raw = NodeFS.readFileSync(NodePath.join(root, "reviewed", spec.revision + ".patch"));
      expect(NodeCrypto.hash("sha256", raw)).toBe(primary);
    } else {
      expect(packageForPatch(spec.id, primary)?.manifest.base).toBe(spec.revision);
    }

    // Additional reviewed patches can ship before their package is registered.
    using tmp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "reviewed-patches-"));
    const editions = createEditorSourceEditions(tmp.path, { basePatchesDir: () => root });
    const extras = spec.additionalReviewedPatches ?? [];
    for (const digest of [
      primary,
      ...extras.flatMap((patch) => [patch.sha256, ...(patch.previousPatchIds ?? [])]),
    ]) {
      const patch = await editions.batchPatch(spec.id, digest);
      if (!patch) throw new Error(`Missing or invalid reviewed patch for ${spec.id}: ${digest}`);
      expect(NodeCrypto.hash("sha256", patch.text)).toBe(digest);
      expect(validEditorPatch(spec, patch.text)).toBe(true);
    }
  },
);

it.each(editorSourceSpecs.filter((entry) => entry.previousReviewedPatchSha256?.length))(
  "$id: every earlier reviewed version ships its exact patch",
  async (spec) => {
    const dir = NodePath.join(
      mods,
      editorModsName(spec.id),
      packageForPatch(spec.id, spec.reviewedPatchSha256!)!.id,
      "previous",
    );
    expect(NodeFS.readdirSync(dir).toSorted()).toEqual(
      spec.previousReviewedPatchSha256!.map((digest) => digest + ".patch").toSorted(),
    );
    for (const digest of spec.previousReviewedPatchSha256!) {
      const text = NodeFS.readFileSync(NodePath.join(dir, digest + ".patch"), "utf8");
      expect(NodeCrypto.hash("sha256", text)).toBe(digest);
      expect(validEditorPatch(spec, text)).toBe(true);
    }
  },
);

it("offers every pinned source mod for installable editors unless deliberately withheld", () => {
  const withheld = new Map([
    ["figcraft-explode-layers", "The keyboard flow still needs verification."],
    ["photocraft-smooth-brush", "Lines end short of the pointer."],
  ]);
  const listed = new Set<string>(desktopSourcePackages.map(({ manifest }) => manifest.id));
  for (const spec of editorSourceSpecs) {
    const root = NodePath.join(mods, editorModsName(spec.id));
    if (!NodeFS.existsSync(root)) continue;
    const offered = new Set([
      spec.reviewedPatchSha256,
      ...(spec.additionalReviewedPatches ?? []).map(({ sha256 }) => sha256),
    ]);
    for (const dir of NodeFS.readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const path = NodePath.join(root, dir.name, "mod.json");
      if (!NodeFS.existsSync(path)) continue;
      const { id, kind } = JSON.parse(NodeFS.readFileSync(path, "utf8"));
      if (kind !== "source") continue;
      const patch = NodeFS.readFileSync(NodePath.join(root, dir.name, "changes.patch"));
      const digest = NodeCrypto.hash("sha256", patch);
      if (withheld.has(id)) {
        expect(listed.has(id), id).toBe(false);
        expect(offered.has(digest), id).toBe(false);
        continue;
      }
      expect(packageForPatch(spec.id, digest)?.manifest.id, id).toBe(id);
      expect(listed.has(id), id).toBe(true);
      expect(offered.has(digest), id).toBe(true);
    }
  }
});

it("every wired reviewed mod matches spec.revision, catalog version, and packaged mods", () => {
  const catalogById = new Map(artcraftCatalog.map((app) => [app.id, app]));
  const packagedByApp = new Map<
    string,
    Array<[string, (typeof sourcePackages)[keyof typeof sourcePackages]]>
  >();
  for (const [id, pkg] of Object.entries(sourcePackages)) {
    const list = packagedByApp.get(pkg.manifest.app) ?? [];
    list.push([id, pkg]);
    packagedByApp.set(pkg.manifest.app, list);
  }
  for (const spec of editorSourceSpecs) {
    const catalogApp = catalogById.get(spec.id);
    if (catalogApp?.web) {
      expect(catalogApp.web.version, `${spec.id} catalog/source version`).toBe(spec.version);
    }
    if (spec.id !== "univer") {
      for (const [id, pkg] of packagedByApp.get(spec.id) ?? []) {
        expect(pkg.manifest.base, `${spec.id} packaged mod ${id} base`).toBe(spec.revision);
      }
    }
    if (spec.reviewedPatchSha256 && spec.id !== "univer") {
      const primary = packageForPatch(spec.id, spec.reviewedPatchSha256);
      expect(primary?.manifest.base, `${spec.id} primary base`).toBe(spec.revision);
      const packagedPrev =
        primary && "previousPatchIds" in primary ? primary.previousPatchIds : undefined;
      if (packagedPrev?.length) {
        for (const digest of packagedPrev) {
          expect(
            spec.previousReviewedPatchSha256 ?? [],
            `${spec.id} primary missing previousPatchId ${digest}`,
          ).toContain(digest);
        }
      }
    }
    for (const extra of spec.additionalReviewedPatches ?? []) {
      const pkg = packageForPatch(spec.id, extra.sha256);
      if (!pkg) continue;
      expect(pkg.manifest.base, `${spec.id} additional ${pkg.id} base`).toBe(spec.revision);
      const packagedPrev = "previousPatchIds" in pkg ? pkg.previousPatchIds : undefined;
      if (packagedPrev?.length) {
        for (const digest of packagedPrev) {
          expect(
            extra.previousPatchIds ?? [],
            `${spec.id} additional ${pkg.id} missing previousPatchId ${digest}`,
          ).toContain(digest);
        }
      }
    }
  }
});

it("withPackagedPreviousIds wires previousPatchIds for primary and additional mods when omitted", () => {
  const figcraft = editorSourceSpecs.find((spec) => spec.id === "figcraft");
  expect(figcraft).toBeDefined();
  const { previousReviewedPatchSha256: _droppedPrimary, ...withoutPrimary } = figcraft!;
  const stripped: EditorSourceSpec = {
    ...withoutPrimary,
    ...(withoutPrimary.additionalReviewedPatches
      ? {
          additionalReviewedPatches: withoutPrimary.additionalReviewedPatches.map(
            ({ previousPatchIds: _dropped, ...rest }) => rest,
          ),
        }
      : {}),
  };
  const wired = withPackagedPreviousIds(stripped);
  expect(wired.previousReviewedPatchSha256?.length).toBeGreaterThan(0);
  const swatch = wired.additionalReviewedPatches?.find(
    (patch) => packageForPatch("figcraft", patch.sha256)?.id === "figcraft-swatch-pinning",
  );
  expect(swatch?.previousPatchIds?.length).toBeGreaterThan(0);
  expect(withPackagedPreviousIds(figcraft!)).toBe(figcraft);
});
