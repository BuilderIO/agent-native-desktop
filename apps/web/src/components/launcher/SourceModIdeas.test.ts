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
  expect(names).toEqual(["Code window", "Fixed Dark Mode", "Slides sidebar"]);
  expect(editorPatchIdea("excalidraw", "0".repeat(64))).toBeNull();
  expect(editorPatchIdea("excalidraw", sourcePackages["excalidraw-slides"].patchId)?.name).toBe(
    "Slides sidebar",
  );
});
