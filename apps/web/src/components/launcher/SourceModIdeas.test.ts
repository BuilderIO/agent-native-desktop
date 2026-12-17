import { editorSourceById } from "@agent-native/shell/editorSources";
import { expect, it } from "vite-plus/test";
import { editorPatchIdea } from "./SourceModIdeas";

it("describes the Darkroom Layout card with the layout its pinned patch ships", () => {
  const [patch] = editorSourceById("photocraft")?.additionalReviewedPatches ?? [];
  const idea = patch && editorPatchIdea("photocraft", patch.sha256);
  expect(idea && "patchSha256" in idea ? idea.patchSha256 : undefined).toBe(patch?.sha256);
  expect(idea && "patchSummary" in idea ? idea.patchSummary : undefined).toBe(patch?.description);
});
