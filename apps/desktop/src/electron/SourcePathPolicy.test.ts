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
  const lightcraft = editorSourceById("lightcraft")!;
  for (const path of lightcraft.baseOnlyPaths!) {
    expect(sourcePathAllowed(lightcraft, path, "base")).toBe(true);
    expect(isAllowedSourceModPath(lightcraft.id, path)).toBe(false);
  }
  expect(sourcePathAllowed(lightcraft, "crates/ui-egui/locales/other.json", "base")).toBe(false);
  for (const path of skylineEditorSpec.baseOnlyPaths) {
    expect(sourcePathAllowed(skylineEditorSpec, path, "base")).toBe(true);
    expect(sourcePathAllowed(skylineEditorSpec, path)).toBe(false);
  }
  for (const scope of ["base", "mod"] as const) {
    expect(sourcePathAllowed(skylineEditorSpec, "src/messages/Sponsored.tsx", scope)).toBe(false);
    expect(sourcePathAllowed(skylineEditorSpec, "src/messages/Message.tsx", scope)).toBe(true);
  }
});

it("lets a T3 mod change the server and shared packages, but not the database or build files", () => {
  for (const path of [
    "apps/web/src/index.css",
    "apps/server/src/orchestration-v2/Orchestrator.ts",
    "packages/contracts/src/orchestrationV2.ts",
  ])
    expect(isAllowedSourceModPath("t3", path)).toBe(true);
  for (const path of [
    "apps/server/src/persistence/Migrations.ts",
    "apps/server/src/persistence/Migrations/099_Mod.ts",
    "apps/server/package.json",
    "apps/server/vite.config.ts",
    "apps/desktop/src/main.ts",
    "packages/contracts/package.json",
    "packages/contracts/src/../../escape.ts",
  ])
    expect(isAllowedSourceModPath("t3", path)).toBe(false);
});

it.each(["dart", "maven"] as const)("checks path segments before accepting %s roots", (kind) => {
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
});

it("accepts Vue only for the editor that declares it and keeps build configuration sealed", () => {
  expect(isAllowedSourceModPath("openpencil", "src/Canvas.vue")).toBe(true);
  expect(isAllowedSourceModPath("excalidraw", "excalidraw-app/Canvas.vue")).toBe(false);
  for (const id of ["openpencil", "openslide", "opendaw", "opendesign", "presenton"] as const) {
    const spec = editorSourceById(id)!;
    for (const path of spec.baseOnlyPaths!) {
      expect(sourcePathAllowed(spec, path, "base")).toBe(true);
      expect(isAllowedSourceModPath(id, path)).toBe(false);
      const alias = path.replace(/([^/]+)\./, (file) => file.toUpperCase());
      expect(isAllowedSourceModPath(id, alias)).toBe(false);
    }
    const root = spec.editableRoots[0]!;
    for (const file of [
      "../outside.ts",
      ".git/config.ts",
      "Node_Modules/code.ts",
      "Package.json",
      "vite.config.mts",
      "tsconfig.local.json",
    ]) {
      expect(isAllowedSourceModPath(id, root + file)).toBe(false);
    }
  }
  expect(isAllowedSourceModPath("opendesign", "apps/web/tests/ask-claude-bridge.test.ts")).toBe(
    true,
  );
  expect(isAllowedSourceModPath("opendesign", "apps/web/tests/App.test.ts")).toBe(false);
  expect(isAllowedSourceModPath("presenton", "servers/nextjs/app/api/projects/route.ts")).toBe(
    false,
  );
  expect(isAllowedSourceModPath("presenton", "servers/nextjs/app/route.ts")).toBe(false);
  expect(isAllowedSourceModPath("opendaw", "packages/app/studio/src/ui/header/CountIn.sass")).toBe(
    true,
  );
  expect(isAllowedSourceModPath("openpencil", "src/CountIn.sass")).toBe(false);
});
