import { reviewedBlock, ReviewedError } from "./ReviewedFailure.ts";
import * as Schema from "effect/Schema";
export class ReviewedConflict extends Schema.TaggedError<ReviewedConflict>()("ReviewedConflict", {
  message: Schema.String,
  cause: Schema.Unknown,
  modId: Schema.optionalKey(Schema.String),
  sourceBuild: Schema.optionalKey(Schema.Boolean),
  unclearPlace: Schema.optionalKey(Schema.Boolean),
  retryAlone: Schema.optionalKey(Schema.Boolean),
}) {}
export const isReviewedConflict = Schema.is(ReviewedConflict);

// The draft changed while a reviewed change was built, and the draft was left as it is.
export class ReviewedDraftChanged extends Schema.TaggedError<ReviewedDraftChanged>()(
  "ReviewedDraftChanged",
  { message: Schema.String, cause: Schema.Unknown },
) {}

import { createTransaction } from "../../../../agent-native/upstream/packages/mods/desktop/transaction.ts";
export {
  patchMismatch,
  type ReviewedState,
  type ReviewedChange,
} from "../../../../agent-native/upstream/packages/mods/desktop/transaction.ts";
export const commitReviewed = createTransaction({
  blocked: reviewedBlock,
  conflict: (fields) => new ReviewedConflict(fields),
  changed: (fields) => new ReviewedDraftChanged(fields),
  failure: (kind, message, options) => new ReviewedError(kind, message, options),
});
