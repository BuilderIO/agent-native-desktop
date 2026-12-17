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

export const reviewedCommands = [
  "reviewedList",
  "reviewedInstall",
  "reviewedUpdate",
  "reviewedCancel",
  "reviewedRemove",
  "reviewedUndo",
  "reviewedRetry",
] as const;
export type ReviewedCommand = (typeof reviewedCommands)[number];

/** Ordered within a launcher lifetime. A restarted host begins a new sequence. */
export type ReviewedSnapshot = {
  sessionId: string;
  sequence: number;
};

/** One accepted change. An update may move from requestedId to a new catalog ID. */
export type ReviewedAttempt = {
  id: string;
  requestedId: string;
  operation: "install" | "update" | "remove" | "undo";
  phase: "pending" | "failed" | "cancelled" | "committed" | "activated";
};
