import * as Schema from "effect/Schema";

// Stable across host versions and locales. Diagnostic text is never a recovery instruction.
export const ReviewedFailure = Schema.Struct({
  kind: Schema.Literals([
    "blocked-preview",
    "operation-unavailable",
    "stale-revision",
    "deletion-prevented",
    "no-change",
    "conflict",
    "irreversible",
    "draft-changed",
    "unsaved-edits",
    "edits-conflict",
    "disk-space",
    "network",
    "unknown",
  ]),
});
export type ReviewedFailure = typeof ReviewedFailure.Type;
