import { editorSourceById, skylineEditorSpec } from "@agent-native/shell/editorSources";
import { expect, it } from "vite-plus/test";
import { sourcePathAllowed } from "./SourcePathPolicy.ts";
import { isAllowedSourceModPath } from "./SourceModPackage.ts";

it("limits bundled exceptions to their exact path and rejects sponsored surfaces in both scopes", () => {
  const drawing = editorSourceById("excalidraw")!;
  const fixture = "packages/excalidraw/tests/__snapshots__/regressionTests.test.tsx.snap";
  expect(sourcePathAllowed(drawing, fixture, "base")).toBe(true);
  expect(sourcePathAllowed(drawing, fixture + ".snap", "base")).toBe(false);
  expect(isAllowedSourceModPath(drawing.id, fixture)).toBe(false);
  for (const path of skylineEditorSpec.baseOnlyPaths) {
    expect(sourcePathAllowed(skylineEditorSpec, path, "base")).toBe(true);
    expect(sourcePathAllowed(skylineEditorSpec, path)).toBe(false);
  }
  for (const scope of ["base", "mod"] as const) {
    expect(sourcePathAllowed(skylineEditorSpec, "src/messages/Sponsored.tsx", scope)).toBe(false);
    expect(sourcePathAllowed(skylineEditorSpec, "src/messages/Message.tsx", scope)).toBe(true);
  }
});

it.each(["dart", "maven", "git"] as const)(
  "checks path segments before accepting %s roots",
  (kind) => {
    const policy = { kind, editableRoots: ["src/"] };
    for (const path of [
      "src/../a.dart",
      "src//a.dart",
      "src/./a.dart",
      "src/a\0.dart",
      "src/\\a.dart",
      "src2/a.dart",
    ]) {
      expect(sourcePathAllowed(policy, path)).toBe(false);
    }
    expect(sourcePathAllowed(policy, "src/a.dart")).toBe(true);
  },
);

it("accepts Vue only for the editor that declares it and keeps build configuration sealed", () => {
  expect(isAllowedSourceModPath("openpencil", "src/Canvas.vue")).toBe(true);
  expect(isAllowedSourceModPath("excalidraw", "excalidraw-app/Canvas.vue")).toBe(false);
  for (const id of ["openpencil", "opendesign", "openslide", "presenton"] as const) {
    const spec = editorSourceById(id)!;
    for (const path of spec.baseOnlyPaths!) {
      expect(sourcePathAllowed(spec, path, "base")).toBe(true);
      expect(isAllowedSourceModPath(id, path)).toBe(false);
    }
  }
  expect(isAllowedSourceModPath("presenton", "servers/nextjs/app/api/projects/route.ts")).toBe(
    false,
  );
  expect(isAllowedSourceModPath("presenton", "servers/nextjs/app/route.ts")).toBe(false);
});
