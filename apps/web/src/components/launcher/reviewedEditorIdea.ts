import { editorSourceById } from "@agent-native/shell/editorSources";
import { editorPatchIdea } from "./SourceModIdeas";

export function reviewedEditorIdea(appId: string, id: string) {
  if (!id.startsWith(appId + ":")) return;
  const digest = id.slice(appId.length + 1);
  const spec = editorSourceById(appId);
  if (spec?.reviewedPatchSha256 === digest) return editorPatchIdea(appId);
  if (spec?.additionalReviewedPatches?.some((patch) => patch.sha256 === digest))
    return editorPatchIdea(appId, digest);
}
