// @effect-diagnostics nodeBuiltinImport:off -- Isolated real builds of upstream editors.
import { editorSourceById } from "@agent-native/shell/editorSources";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { expect, it } from "vite-plus/test";
import { createEditorSourceEditions } from "./EditorSourceEditions.ts";

const id = process.env.DESIGN_E2E_APP;
const source = process.env.DESIGN_E2E_SOURCE;
// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Opt-in checkout and toolchain builds can take minutes.
it.skipIf(!id || !source)(
  "builds the pinned editor, installs its source mods, and restores the original",
  { timeout: 3600000 },
  async () => {
    if (!id || !source) throw new Error("Missing local source.");
    const spec = editorSourceById(id)!;
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "design-install-"),
    );
    const editions = createEditorSourceEditions(tmp.path, {
      resolveSpec: (app) => (app === id ? { ...spec, source } : undefined),
      basePatchesDir: () =>
        NodePath.resolve(import.meta.dirname, "../../../../agent-native/mods", id),
    });
    expect(await editions.reviewedIds()).toContain(id);
    await editions.ensureTools(id, async () => true);
    await editions.installBase(id);
    const first = await editions.activeDist(id);
    expect(first).toBeDefined();
    const entryFile = "index.html";
    const entryHtml = async () =>
      NodeFSP.readFile(NodePath.join((await editions.activeDist(id))!.dir, entryFile), "utf8");
    const original = await entryHtml();
    expect(original).toMatch(/<html/i);
    const entry = await editions.batchPatch(id, spec.reviewedPatchSha256);
    expect(entry).toBeDefined();
    const patches = [
      { id: id + ":" + spec.reviewedPatchSha256, name: "Primary", patch: entry!.text },
    ];
    const signal = new AbortController().signal;
    await editions.applyReviewed(id, { operation: "install", patches, signal });
    expect((await editions.activeDist(id))?.id).not.toBe(first!.id);
    expect((await editions.batchPatch(id, spec.reviewedPatchSha256))?.installed).toBe(true);
    const correction = id === "pireel" ? spec.additionalReviewedPatches?.[0] : undefined;
    const secondary = correction && (await editions.batchPatch(id, correction.sha256));
    const second = correction &&
      secondary && {
        id: id + ":" + correction.sha256,
        name: correction.name,
        patch: secondary.text,
      };
    if (id === "pireel") expect(second).toBeDefined();
    if (second)
      await editions.applyReviewed(id, { operation: "install", patches: [second], signal });
    await editions.applyReviewed(id, { operation: "remove", patches, signal });
    if (second && correction) {
      expect((await editions.batchPatch(id, correction.sha256))?.installed).toBe(true);
      await editions.applyReviewed(id, { operation: "remove", patches: [second], signal });
      expect((await editions.batchPatch(id, correction.sha256))?.installed).toBe(false);
    }
    expect((await editions.batchPatch(id, spec.reviewedPatchSha256))?.installed).toBe(false);
    expect(await entryHtml()).toMatch(/<html/i);
  },
);
