import { editorSourceById } from "@agent-native/shell/editorSources";
import { packageForPatch, t3Artwork } from "@agent-native/shell/sourcePackages";
import type { ModCapture } from "./ModScreenshot";
import type { Artwork } from "./T3ModCard";
import { editorPatchIdea } from "./SourceModIdeas";

export function reviewedEditorIdea(appId: string, id: string) {
  if (!id.startsWith(appId + ":")) return;
  const digest = id.slice(appId.length + 1);
  const spec = editorSourceById(appId);
  if (spec?.reviewedPatchSha256 === digest) return editorPatchIdea(appId);
  if (spec?.additionalReviewedPatches?.some((patch) => patch.sha256 === digest))
    return editorPatchIdea(appId, digest);
}

/** Which listing a reviewed mod is shown as. Store links and cards must agree on it. */
export function reviewedListing(appId: string, id: string) {
  const digest = id.slice(appId.length + 1);
  const kind = appId === "t3" ? ((t3Artwork.get(digest) ?? "custom") as Artwork) : null;
  const idea = reviewedEditorIdea(appId, id);
  const capture: ModCapture | undefined =
    kind === "simple-sidebar" ||
    kind === "browser-element-picker" ||
    kind === "sidebar" ||
    kind === "inbox"
      ? kind
      : idea && "capture" in idea
        ? idea.capture
        : undefined;
  const promoId =
    packageForPatch(appId, digest)?.id ?? capture ?? (kind && kind !== "custom" ? kind : id);
  return { kind, capture, promoId };
}
