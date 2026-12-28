// oxlint-disable effecttsgo/node-builtin-import -- Verify checked-in packages and disposable imports.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import {
  sourcePackages,
  packageForPatch,
  t3Artwork,
  desktopSourcePackages,
} from "@agent-native/shell/sourcePackages";
import {
  dbeaverComparePatchSha256,
  appFlowyMentionsSha256,
  appFlowyMarkdownSha256,
  checkRecipientsPatchSha256,
  splitInboxPatchSha256,
  editorSourceById,
} from "@agent-native/shell/editorSources";
import { DBEAVER_COMPARE, readDBeaverPackage } from "./DBeaverApp.ts";
import { APPFLOWY_SOURCE } from "./AppFlowySource.ts";
import { validEditorPatch } from "./EditorSourceEditions.ts";
import { readModPackage } from "../../../../agent-native/upstream/packages/mods/desktop/modPackage.ts";
import { createEditorModFile, createSourceModStore } from "./SourceModStore.ts";
import { reviewedRevision, reviewedRevisions, reviewedT3Mods } from "./ReviewedT3Mods.ts";
import { sourceModKey, formatModPackageMarkdown } from "./SourceModPackage.ts";
import { dbgate } from "./localWeb/dbgate.ts";

const root = NodePath.resolve(import.meta.dirname, "../../../../agent-native/upstream/mods");
const pins: Record<string, string> = JSON.parse(
  NodeFS.readFileSync(NodePath.join(root, "source-lock.json"), "utf8"),
);

it("keeps source mods for native apps out of the Store and ships their other mods", async () => {
  const { nativeApps } =
    await import("../../../../agent-native/upstream/packages/mods/src/native-apps.ts");
  const nativeIds = new Set(nativeApps.map((app) => app.id));
  const offered = new Set(desktopSourcePackages.map(({ manifest }) => manifest.id));
  expect(offered.has("ghostty-tag-agent")).toBe(false);
  expect(offered.has("zed-test-screenshot")).toBe(false);
  expect([...offered].some((id) => id.startsWith("vscode-"))).toBe(false);
  // Only source mods for native apps and the withheld ones leave; presets stay.
  const withheld = ["figcraft-explode-layers"];
  const removed = Object.values(sourcePackages)
    .map(({ manifest }) => manifest)
    .filter(({ id }) => !offered.has(id));
  for (const manifest of removed) {
    expect(
      withheld.includes(manifest.id) || (manifest.kind === "source" && nativeIds.has(manifest.app)),
    ).toBe(true);
  }
  expect(removed.length).toBeGreaterThan(0);
});

it("pins the Compare results source, bundle and gallery", () => {
  const pkg = readDBeaverPackage(
    NodePath.join(root, "dbeaver", DBEAVER_COMPARE.packageId),
    DBEAVER_COMPARE,
  );
  expect(NodeCrypto.hash("sha256", pkg.patch)).toBe(dbeaverComparePatchSha256);
  expect(
    NodeCrypto.hash("sha256", NodeFS.readFileSync(NodePath.join(root, "dbeaver/compare.jar"))),
  ).toBe(DBEAVER_COMPARE.jarSha256);
  expect(pkg.manifest.screenshots).toHaveLength(2);
});

it.each([
  ["export-markdown", appFlowyMarkdownSha256, ["assets/preview-1.webp", "assets/preview-2.webp"]],
  ["agent-mentions", appFlowyMentionsSha256, ["assets/preview-1.webp"]],
])("pins the compiled AppFlowy %s package and gallery", (name, pin, screenshots) => {
  const pkg = readModPackage(NodePath.join(root, `appflowy/appflowy-${name}`));
  expect(pkg.manifest.base).toBe(APPFLOWY_SOURCE.commit);
  expect(pkg.manifest.kind).toBe("compiled");
  expect(pkg.manifest.defaultOn).toBe(false);
  expect(pkg.manifest.screenshots).toEqual(screenshots);
  expect(NodeCrypto.hash("sha256", pkg.patch)).toBe(pin);
});

it("binds every offered source mod to the reviewed package, base and installed identity", () => {
  const paths = Object.values(sourcePackages).map(({ manifest: m }) => m.app + "/" + m.id);
  expect(Object.keys(pins).sort()).toEqual(paths.sort());
  const discovered = NodeFS.globSync("*/*/mod.json", { cwd: root })
    .map((file) => readModPackage(NodePath.join(root, NodePath.dirname(file))).manifest)
    .filter((m) => m.kind === "source")
    .map((m) => m.app + "/" + m.id);
  expect(discovered.sort()).toEqual(paths);
  for (const { manifest, patchId } of Object.values(sourcePackages)) {
    const path = manifest.app + "/" + manifest.id;
    const pkg = readModPackage(NodePath.join(root, path));
    expect(pkg.digest, path).toBe(pins[path]);
    expect(pkg.manifest).toEqual(manifest);
    expect(packageForPatch(manifest.app, patchId)?.id).toBe(manifest.id);
    expect(packageForPatch("wrong", patchId)).toBeUndefined();
    const t3 = manifest.app === "t3";
    expect(NodeCrypto.hash("sha256", (t3 ? manifest.base : "") + pkg.patch)).toBe(patchId);
    if (patchId === sourcePackages["excalidraw-run-diagram"].patchId) {
      expect(manifest.id).toBe("excalidraw-run-diagram");
      expect(manifest.app).toBe("excalidraw");
      expect(manifest).toHaveProperty("target", { repo: "excalidraw/excalidraw", subdir: "." });
      expect(manifest.base).toBe(editorSourceById("excalidraw")?.revision);
    } else if ("target" in manifest) {
      const repos: Record<string, string> = {
        vscode: "microsoft/vscode",
        ghostty: "ghostty-org/ghostty",
        zed: "zed-industries/zed",
      };
      expect(manifest.target).toEqual({ repo: repos[manifest.app], subdir: "." });
      expect(editorSourceById(manifest.app)).toBeUndefined();
    } else if (manifest.app === "dbgate") {
      // A local web app, not an editor source: its mods build on the commit of the pinned release.
      expect(editorSourceById(manifest.app)).toBeUndefined();
      expect(dbgate.version).toBe("7.4.0");
      expect(manifest.base).toBe("a2b36ee098b586811c89d5dcbe454c44023ee389");
    } else if (!t3) expect(editorSourceById(manifest.app)?.revision).toBe(manifest.base);
    else {
      const payload =
        manifest.id === "last-project"
          ? createSourceModStore().list()[0]
          : reviewedT3Mods.get(patchId)?.payload;
      expect(payload).toMatchObject({
        base: manifest.base,
        patch: pkg.patch,
        name: manifest.title,
        context: pkg.readme,
      });
    }
  }
});

it("offers Zoom clicks and Copy chapters as independent HyperFrames mods", () => {
  const editions = editorSourceById("hyperframes")?.additionalReviewedPatches;
  const ids = ["hyperframes-zoom-clicks", "hyperframes-copy-chapters"] as const;
  const touchedPaths = ids.map((id) => {
    const { manifest, patchId } = sourcePackages[id];
    expect(manifest.defaultOn).toBe(false);
    expect(editions).toContainEqual(expect.objectContaining({ sha256: patchId }));
    const { patch } = readModPackage(NodePath.join(root, "hyperframes", id));
    return [...patch.matchAll(/^diff --git a\/(\S+) b\/\S+$/gm)].map((match) => match[1]);
  });
  expect(touchedPaths[0]?.some((path) => touchedPaths[1]?.includes(path))).toBe(false);
});

it("recognizes all previous revisions without offering them as current", () => {
  const old = reviewedRevisions.flatMap((row) => row.previous);
  const saved = NodeFS.readdirSync(
    NodePath.join(
      import.meta.dirname,
      "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3",
    ),
  ).filter((file) => file.endsWith(".json"));
  expect(old).toHaveLength(saved.length);
  for (const { id, payload } of old) {
    expect(NodeCrypto.hash("sha256", payload.base + payload.patch)).toBe(id);
    const revision = reviewedRevision(payload.patch);
    if (!revision) throw new Error("Missing revision for " + id);
    expect(revision.previous).toContainEqual({ id, payload });
    expect(reviewedT3Mods.has(id)).toBe(false);
    expect(t3Artwork.get(id)).toBe(t3Artwork.get(revision.id));
  }
});

it("imports a folder through the app validator and keeps adaptation notes in the untrusted block", async () => {
  const open = async () => NodePath.join(root, "t3/simple-sidebar/mod.json");
  const mod = await createSourceModStore({ open }).importFile();
  expect(mod).toBeDefined();
  if (!mod) throw new Error("Missing mod");
  expect(sourceModKey(mod)).toBe(sourcePackages["simple-sidebar"].patchId);
  expect(formatModPackageMarkdown(mod)).toContain("Source and adaptation");
  await expect(createEditorModFile({ open }).importFile("figcraft")).rejects.toThrow();
  const editor = await createEditorModFile({
    open: async () => NodePath.join(root, "excalidraw/excalidraw-dark/mod.json"),
  }).importFile("excalidraw");
  expect(editor?.app).toBe("excalidraw");
});

it("does not turn a submitted folder into a reviewed mod or bypass allowed file checks", async () => {
  using tmp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "submitted-"));
  const dir = NodePath.join(tmp.path, "t3/simple-sidebar");
  NodeFS.cpSync(NodePath.join(root, "t3/simple-sidebar"), dir, { recursive: true });
  const store = createSourceModStore({ open: async () => NodePath.join(dir, "mod.json") });
  NodeFS.writeFileSync(
    NodePath.join(dir, "changes.patch"),
    "diff --git a/index.ts b/index.ts\n--- a/index.ts\n+++ b/index.ts\n@@ -1 +1 @@\n-before\n+after\n",
  );
  await expect(store.importFile()).rejects.toThrow();
  expect(store.list().map((row) => row.name)).toEqual(["New Chat in Last Project"]);
});

it("allows hash-named earlier patches without changing the package digest and rejects other files", () => {
  using tmp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "previous-"));
  const dir = NodePath.join(tmp.path, "excalidraw/excalidraw-code");
  NodeFS.cpSync(NodePath.join(root, "excalidraw/excalidraw-code"), dir, { recursive: true });
  const digest = readModPackage(dir).digest;
  expect(digest).toBe(pins["excalidraw/excalidraw-code"]);
  const previous = NodePath.join(dir, "previous");
  const [name] = NodeFS.readdirSync(previous);
  NodeFS.writeFileSync(NodePath.join(previous, "extra.patch"), "x");
  expect(() => readModPackage(dir)).toThrow("previous patch");
  NodeFS.rmSync(NodePath.join(previous, "extra.patch"));
  NodeFS.appendFileSync(NodePath.join(previous, name!), "\n");
  expect(() => readModPackage(dir)).toThrow("previous patch digest");
});

it("validates additional source patches against their editor path policies", () => {
  for (const id of [
    "excalidraw-agent-mentions",
    "figcraft-pdf-page-order",
    "figcraft-merge-shades",
    "deckcraft-estimate-pacing",
    "deckcraft-flag-overflow",
    "wordcraft-find-repeats",
    "wordcraft-check-acronyms",
    "designcraft-size-cover",
    "designcraft-weigh-copies",
    "cadcraft-total-paths",
    "cadcraft-group-circles",
    "filmcraft-copy-chapters",
    "filmcraft-zoom-clicks",
    "soundcraft-select-alternates",
    "soundcraft-strum-chords",
    "materialcraft-find-dead-ends",
    "materialcraft-trace-impact",
    "effectcraft-find-gaps",
    "effectcraft-find-busy-frames",
    "gridcraft-unpivot-columns",
    "gridcraft-compare-sheets",
    "notecraft-show-backlinks",
    "notecraft-find-broken-links",
    "mailcraft-split-inbox",
    "mailcraft-check-audience",
    "vectorcraft-compare-gaps",
    "vectorcraft-flag-fractional-edges",
    "lightcraft-focus-peaking",
    "lightcraft-blink-compare",
    "figcraft-explode-layers",
    "excalidraw-run-diagram",
    "lightcraft-darkroom",
    "solidcraft-check-bed-fit",
    "solidcraft-compare-blanks",
    "texturecraft-check-seams",
    "texturecraft-budget-maps",
    "opendaw-select-alternates",
    "actual-budget-check-balances",
    "actual-budget-find-repeats",
    "pireel-import-captions",
    "pireel-correct-all",
    "openpencil-spacing-guides",
    "openpencil-remap-fonts",
    "openpencil-copy-all-text",
    "openslide-speaker-notes",
    "jspaint-mirror-brush",
    "jspaint-tile-preview",
  ] as const) {
    const entry = sourcePackages[id];
    const spec = editorSourceById(entry.manifest.app)!;
    const pkg = readModPackage(NodePath.join(root, entry.manifest.app, id));
    expect(validEditorPatch(spec, pkg.patch), id).toBe(true);
    if (id === "openpencil-spacing-guides") {
      const additions = pkg.patch
        .split("\n")
        .filter((line) => line.startsWith("+"))
        .join("\n");
      expect(additions).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|https?:\/\//);
    }
  }
});

it("validates Flagship Mod Pack 3 patches against their app path policies", () => {
  const opencodeEntry = sourcePackages["opencode-diff-bookmarks"];
  const opencodeSpec = editorSourceById("opencode")!;
  const opencodePkg = readModPackage(NodePath.join(root, "opencode", "opencode-diff-bookmarks"));
  expect(validEditorPatch(opencodeSpec, opencodePkg.patch)).toBe(true);

  const msPkg = readModPackage(NodePath.join(root, "mailspring", "mailspring-smart-followups"));
  expect(msPkg.manifest.kind).toBe("extension");
  expect(msPkg.manifest.screenshots).toHaveLength(2);

  for (const [id, pkg] of [
    ["opencode-diff-bookmarks", opencodePkg],
    ["mailspring-smart-followups", msPkg],
  ] as const) {
    const additions = pkg.patch
      .split("\n")
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .join("\n");
    expect(additions, id).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|https?:\/\//);
  }
  expect(opencodeEntry.manifest.screenshots).toHaveLength(2);
});

it("matches the reviewed Split inbox extension patch", () => {
  const pkg = readModPackage(NodePath.join(root, "mailspring", "mailspring-split-inbox"));
  expect(NodeCrypto.hash("sha256", pkg.patch)).toBe(splitInboxPatchSha256);
});

it("matches the reviewed Check recipients extension patch", () => {
  const pkg = readModPackage(NodePath.join(root, "mailspring", "mailspring-check-recipients"));
  expect(NodeCrypto.hash("sha256", pkg.patch)).toBe(checkRecipientsPatchSha256);
});

it("validates the hill-climbed Mailspring Mail commands mod", () => {
  const pkg = readModPackage(NodePath.join(root, "mailspring", "keyboard-triage"));
  expect(pkg.manifest.title).toBe("Mail commands");
  expect(pkg.manifest.screenshots).toEqual(["assets/preview-1.webp", "assets/preview-2.webp"]);
});
