import { m } from "~/i18n/messages";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { expect, it } from "vite-plus/test";
import { editorPatchIdea } from "./SourceModIdeas";

it("describes the Darkroom Layout card with the layout its pinned patch ships", () => {
  const [patch] = editorSourceById("photocraft")?.additionalReviewedPatches ?? [];
  const idea = patch && editorPatchIdea("photocraft", patch.sha256);
  expect(idea && "patchSha256" in idea ? idea.patchSha256 : undefined).toBe(patch?.sha256);
  expect(idea && "patchSummary" in idea ? idea.patchSummary : undefined).toBe(patch?.description);
});

it("gives each Excalidraw mod its own card and never borrows the Code window", () => {
  const spec = editorSourceById("excalidraw")!;
  const base = editorPatchIdea("excalidraw");
  expect(base?.name).toBeTruthy();
  const names = [base!.name];
  for (const patch of spec.additionalReviewedPatches ?? []) {
    const idea = editorPatchIdea("excalidraw", patch.sha256);
    expect(idea, patch.name).not.toBeNull();
    expect(idea!.patchSummary).toBe(patch.description);
    expect(idea!.instructions).not.toBe(base!.instructions);
    names.push(idea!.name);
  }
  expect(new Set(names).size).toBe(names.length);
  expect(names).toEqual([
    "Code window",
    "Fixed Dark Mode",
    "Present frames",
    "Paste table",
    "Insert equation",
    "Export grid",
    "Highlight words",
    "Select branch",
    "Tidy diagram",
    "Run diagram",
    "Agent mentions",
  ]);
  expect(editorPatchIdea("excalidraw", "0".repeat(64))).toBeNull();
  expect(editorPatchIdea("excalidraw", sourcePackages["excalidraw-slides"].patchId)?.name).toBe(
    "Present frames",
  );
});

it("gives each FigCraft, PDFCraft, Squoosh and openDAW mod its own card", () => {
  expect(editorPatchIdea("figcraft", sourcePackages["figcraft-explode-layers"].patchId)).toBeNull();
  for (const [appId, expected] of [
    [
      "figcraft",
      [
        "Classic UI",
        "Pinned Swatches",
        "Export sets",
        "PDF page order",
        "Merge shades",
        "Compare gaps",
        "Stress test text",
        "Simulate colorblindness",
        "Check tap zones",
      ],
    ],
    [
      "pdfcraft",
      [
        "Compare scanned text",
        "Agent mentions",
        "Find blanks",
        "Find duplicate pages",
        "Interleave scans",
        "Split spreads",
      ],
    ],
    ["posthog", ["Pin baseline", "Rotate dashboards"]],
    ["opendaw", ["Strip silence", "Select alternates"]],
    ["opendesign", ["Design feedback", "Check tap targets"]],
    ["presenton", ["Deck feedback", "Flag overflow"]],
    ["actual-budget", ["Check balances", "Find possible duplicates"]],
    ["pireel", ["Import captions", "Find and replace"]],
    [
      "squoosh",
      [
        "Compress multiple images",
        "Compression recipes",
        "Crop freely",
        "Choose background",
        "Limit size",
      ],
    ],
  ] as const) {
    const spec = editorSourceById(appId)!;
    const base = editorPatchIdea(appId);
    expect(base?.name).toBeTruthy();
    const names = [base!.name];
    for (const patch of spec.additionalReviewedPatches ?? []) {
      const idea = editorPatchIdea(appId, patch.sha256);
      expect(idea, patch.name).not.toBeNull();
      expect(idea!.patchSummary).toBe(patch.description);
      expect(idea!.instructions).not.toBe(base!.instructions);
      names.push(idea!.name);
    }
    expect(names.map((name) => m(name))).toEqual([...expected]);
  }
});

it("maps each additional editor patch to its own distinct card", () => {
  for (const [appId, modId, expectedName] of [
    ["openpencil", "openpencil-spacing-guides", "Compare gaps"],
    ["openpencil", "openpencil-remap-fonts", "Remap fonts"],
    ["openpencil", "openpencil-stress-test-text", "Stress test text"],
    ["openpencil", "openpencil-preview-breakpoints", "Preview breakpoints"],
    ["openpencil", "openpencil-simulate-colorblindness", "Simulate colorblindness"],
    ["openpencil", "openpencil-export-sets", "Export sets"],
    ["openpencil", "openpencil-merge-shades", "Merge shades"],
    ["openpencil", "openpencil-copy-all-text", "Copy all text"],
    ["univer", "univer-agent-mentions", "Agent mentions"],
    ["univer", "univer-formula-auditor", "Audit formulas"],
    ["openslide", "openslide-skip-slides", "Skip slides"],
    ["openslide", "openslide-speaker-notes", "Rehearse slide timing"],
    ["openslide", "openslide-print-handouts", "Print handouts"],
    ["openslide", "openslide-loop-slides", "Loop slides"],
    ["openslide", "openslide-speaker-teleprompter", "Speaker teleprompter"],
    ["posthog", "posthog-rotate-dashboards", "Rotate dashboards"],
  ] as const) {
    const pkg = sourcePackages[modId];
    const idea = editorPatchIdea(appId, pkg.patchId);
    expect(idea, modId).not.toBeNull();
    expect(idea!.name).toBe(expectedName);
    expect(idea!.instructions).toBe(pkg.manifest.metadata.intent);
  }
});

it("maps Flagship Mod Pack 3 OpenCode bookmarks patch to its own distinct card", () => {
  const pkg = sourcePackages["opencode-diff-bookmarks"];
  const idea = editorPatchIdea("opencode", pkg.patchId);
  expect(idea).not.toBeNull();
  expect(idea!.name).toBe("Diff bookmarks");
  expect(idea!.instructions).toBe(pkg.manifest.metadata.intent);
});

it("maps Univer source patches to their own distinct cards", () => {
  for (const [modId, expectedName] of [
    ["univer-compare-sheets", "Compare sheets"],
    ["univer-split-rows", "Split rows"],
    ["univer-quick-pivot", "Quick pivot"],
    ["univer-keep-latest", "Keep latest"],
    ["univer-highlight-duplicates", "Highlight duplicates"],
    ["univer-unpivot-columns", "Unpivot columns"],
    ["univer-match-names", "Match names"],
  ] as const) {
    const pkg = sourcePackages[modId];
    const idea = editorPatchIdea("univer", pkg.patchId);
    expect(idea, modId).not.toBeNull();
    expect(idea!.name).toBe(expectedName);
    expect(idea!.patchSummary).toBe(pkg.manifest.description);
    expect(idea!.instructions).toBe(pkg.manifest.metadata.intent);
  }
});

it("maps GridCraft source patches to their own distinct cards", () => {
  const unpivot = sourcePackages["gridcraft-unpivot-columns"];
  const primary = editorPatchIdea("gridcraft");
  expect(primary).not.toBeNull();
  expect(primary!.name).toBe("Unpivot columns");
  expect(primary!.patchSummary).toBe(unpivot.manifest.description);
  expect(primary!.instructions).toBe(unpivot.manifest.metadata.intent);

  const compare = sourcePackages["gridcraft-compare-sheets"];
  const additional = editorPatchIdea("gridcraft", compare.patchId);
  expect(additional).not.toBeNull();
  expect(additional!.name).toBe("Compare sheets");
  expect(additional!.patchSummary).toBe(compare.manifest.description);
  expect(additional!.instructions).toBe(compare.manifest.metadata.intent);

  expect(editorPatchIdea("gridcraft", "unknown")).toBeNull();
});

it("maps NoteCraft and MailCraft source patches to their own distinct cards", () => {
  const backlinks = sourcePackages["notecraft-show-backlinks"];
  const ncPrimary = editorPatchIdea("notecraft");
  expect(ncPrimary).not.toBeNull();
  expect(ncPrimary!.name).toBe("Show backlinks");
  expect(ncPrimary!.patchSummary).toBe(backlinks.manifest.description);
  expect(ncPrimary!.instructions).toBe(backlinks.manifest.metadata.intent);

  const broken = sourcePackages["notecraft-find-broken-links"];
  const ncAdditional = editorPatchIdea("notecraft", broken.patchId);
  expect(ncAdditional).not.toBeNull();
  expect(ncAdditional!.name).toBe("Find broken links");
  expect(ncAdditional!.patchSummary).toBe(broken.manifest.description);
  expect(ncAdditional!.instructions).toBe(broken.manifest.metadata.intent);
  expect(editorPatchIdea("notecraft", "unknown")).toBeNull();

  const split = sourcePackages["mailcraft-split-inbox"];
  const mcPrimary = editorPatchIdea("mailcraft");
  expect(mcPrimary).not.toBeNull();
  expect(mcPrimary!.name).toBe("Split inbox");
  expect(mcPrimary!.patchSummary).toBe(split.manifest.description);
  expect(mcPrimary!.instructions).toBe(split.manifest.metadata.intent);

  const audience = sourcePackages["mailcraft-check-audience"];
  const mcAdditional = editorPatchIdea("mailcraft", audience.patchId);
  expect(mcAdditional).not.toBeNull();
  expect(mcAdditional!.name).toBe("Check audience");
  expect(mcAdditional!.patchSummary).toBe(audience.manifest.description);
  expect(mcAdditional!.instructions).toBe(audience.manifest.metadata.intent);
  expect(editorPatchIdea("mailcraft", "unknown")).toBeNull();
});

it("maps VectorCraft and LightCraft source patches to their own distinct cards", () => {
  for (const [app, primary, additional, names] of [
    [
      "vectorcraft",
      "vectorcraft-compare-gaps",
      "vectorcraft-flag-fractional-edges",
      ["Compare gaps", "Flag fractional edges"],
    ],
    [
      "lightcraft",
      "lightcraft-focus-peaking",
      "lightcraft-blink-compare",
      ["Focus peaking", "Blink compare"],
    ],
  ] as const) {
    const first = sourcePackages[primary];
    const idea = editorPatchIdea(app);
    expect(idea).not.toBeNull();
    expect(idea!.name).toBe(names[0]);
    expect(idea!.patchSummary).toBe(first.manifest.description);
    expect(idea!.instructions).toBe(first.manifest.metadata.intent);

    const second = sourcePackages[additional];
    const other = editorPatchIdea(app, second.patchId);
    expect(other).not.toBeNull();
    expect(other!.name).toBe(names[1]);
    expect(other!.patchSummary).toBe(second.manifest.description);
    expect(other!.instructions).toBe(second.manifest.metadata.intent);
    expect(editorPatchIdea(app, "unknown")).toBeNull();
  }
  const darkroom = sourcePackages["lightcraft-darkroom"];
  const theme = editorPatchIdea("lightcraft", darkroom.patchId);
  expect(theme!.name).toBe("Darkroom theme");
  expect(theme!.patchSummary).toBe(darkroom.manifest.description);
});

it("maps SolidCraft source patches to their own distinct cards", () => {
  const bedFit = sourcePackages["solidcraft-check-bed-fit"];
  const primary = editorPatchIdea("solidcraft");
  expect(primary).not.toBeNull();
  expect(primary!.name).toBe("Check bed fit");
  expect(primary!.patchSummary).toBe(bedFit.manifest.description);
  expect(primary!.instructions).toBe(bedFit.manifest.metadata.intent);

  const blanks = sourcePackages["solidcraft-compare-blanks"];
  const additional = editorPatchIdea("solidcraft", blanks.patchId);
  expect(additional).not.toBeNull();
  expect(additional!.name).toBe("Compare blanks");
  expect(additional!.patchSummary).toBe(blanks.manifest.description);
  expect(additional!.instructions).toBe(blanks.manifest.metadata.intent);

  expect(editorPatchIdea("solidcraft", "unknown")).toBeNull();
});

it("maps TextureCraft source patches to their own distinct cards", () => {
  const seams = sourcePackages["texturecraft-check-seams"];
  const primary = editorPatchIdea("texturecraft");
  expect(primary).not.toBeNull();
  expect(primary!.name).toBe("Check seams");
  expect(primary!.patchSummary).toBe(seams.manifest.description);
  expect(primary!.instructions).toBe(seams.manifest.metadata.intent);

  const budget = sourcePackages["texturecraft-budget-maps"];
  const additional = editorPatchIdea("texturecraft", budget.patchId);
  expect(additional).not.toBeNull();
  expect(additional!.name).toBe("Budget maps");
  expect(additional!.patchSummary).toBe(budget.manifest.description);
  expect(additional!.instructions).toBe(budget.manifest.metadata.intent);

  expect(editorPatchIdea("texturecraft", "unknown")).toBeNull();
});

it.each([
  ["filmcraft", "filmcraft-copy-chapters", "filmcraft-zoom-clicks"],
  ["soundcraft", "soundcraft-select-alternates", "soundcraft-strum-chords"],
  ["materialcraft", "materialcraft-find-dead-ends", "materialcraft-trace-impact"],
  ["effectcraft", "effectcraft-find-gaps", "effectcraft-find-busy-frames"],
  ["deckcraft", "deckcraft-estimate-pacing", "deckcraft-flag-overflow"],
  ["wordcraft", "wordcraft-find-repeats", "wordcraft-check-acronyms"],
  ["jspaint", "jspaint-mirror-brush", "jspaint-tile-preview"],
] as const)("keeps the two %s review commands independently addressable", (id, first, second) => {
  const primary = sourcePackages[first];
  const extra = sourcePackages[second];
  const spec = editorSourceById(id);
  expect(spec?.reviewedPatchSha256).toBe(primary.patchId);
  expect(spec?.additionalReviewedPatches?.map((patch) => patch.sha256)).toEqual([extra.patchId]);
  for (const pkg of [primary, extra]) {
    expect(editorPatchIdea(id, pkg === primary ? undefined : pkg.patchId)).toMatchObject({
      name: pkg.manifest.title,
      patchSummary: pkg.manifest.description,
      instructions: pkg.manifest.metadata.intent,
      capture: pkg.manifest.id,
    });
  }
  expect(editorPatchIdea(id, "unknown")).toBeNull();
});
