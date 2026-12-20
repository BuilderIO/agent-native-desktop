import { extractPatchFiles } from "./SourceModPackage.ts";
import { reviewedBlock } from "./ReviewedFailure.ts";
import { ReviewedConflict } from "./ReviewedTransaction.ts";
import { createModComposer } from "../../../../agent-native/upstream/packages/mods/desktop/AdaptedMods.ts";
export {
  type AdaptedMod,
  readAdapted,
  writeAdapted,
  carryAdapted,
  adaptedChange,
  mergeChange,
  mergeIndependent,
  adaptationId,
} from "../../../../agent-native/upstream/packages/mods/desktop/AdaptedMods.ts";
export const { composeEditorChange, adaptationFor } = createModComposer({
  extractPatchFiles,
  reviewedBlock,
  conflict: (fields) => new ReviewedConflict(fields),
});
