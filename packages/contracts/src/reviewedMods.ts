import * as Schema from "effect/Schema";

// Stable across host versions and locales. Diagnostic text is never a recovery instruction.
// `stage` and `cause` are optional so a host or client that predates them ignores both. They
// describe which tool step stopped and how, never its output, and they leave `kind` untouched.
export const ReviewedFailureStage = Schema.Literals(["download", "patch", "dependencies", "build"]);
export type ReviewedFailureStage = typeof ReviewedFailureStage.Type;
export const ReviewedFailureCause = Schema.Literals([
  "timeout",
  "exit",
  "output-limit",
  "tool-missing",
]);
export type ReviewedFailureCause = typeof ReviewedFailureCause.Type;

export const ReviewedFailure = Schema.Struct({
  kind: Schema.Literals([
    "blocked-preview",
    "mailcraft-running",
    "app-update-required",
    "operation-unavailable",
    "stale-revision",
    "deletion-prevented",
    "no-change",
    "conflict",
    "unclear-place",
    "irreversible",
    "draft-changed",
    "unsaved-edits",
    "edits-conflict",
    "disk-space",
    "network",
    "unknown",
  ]),
  stage: Schema.optionalKey(ReviewedFailureStage),
  cause: Schema.optionalKey(ReviewedFailureCause),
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
