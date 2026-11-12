import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const AppActionApprovalId = TrimmedNonEmptyString.pipe(Schema.brand("AppActionApprovalId"));
export type AppActionApprovalId = typeof AppActionApprovalId.Type;

export const AppActionApprovalListInput = Schema.Struct({ threadId: ThreadId });
export type AppActionApprovalListInput = typeof AppActionApprovalListInput.Type;

const approvalFields = {
  id: AppActionApprovalId,
  app: TrimmedNonEmptyString,
  tool: TrimmedNonEmptyString,
  arguments: Schema.Unknown,
  expiresAt: Schema.Number,
};
export const PendingAppActionApproval = Schema.Union([
  Schema.Struct({ ...approvalFields, kind: Schema.Literal("desktop_action") }),
  Schema.Struct({
    ...approvalFields,
    kind: Schema.Literal("app_review"),
    url: Schema.String,
    preCleared: Schema.optional(Schema.Boolean),
    clearanceFailed: Schema.optional(Schema.Boolean),
  }),
]);
export type PendingAppActionApproval = typeof PendingAppActionApproval.Type;

export const AppActionApprovalDecisionInput = Schema.Struct({
  threadId: ThreadId,
  id: AppActionApprovalId,
  app: TrimmedNonEmptyString,
  tool: TrimmedNonEmptyString,
  arguments: Schema.Unknown,
  decision: Schema.Literals(["approve", "deny"]),
  reviewOutcome: Schema.optional(
    Schema.Literals(["approved", "denied", "expired", "already_decided", "unavailable"]),
  ),
});
export type AppActionApprovalDecisionInput = typeof AppActionApprovalDecisionInput.Type;

export class AppActionApprovalError extends Schema.TaggedError<AppActionApprovalError>()(
  "AppActionApprovalError",
  { reason: Schema.Literals(["expired", "already_decided", "not_found", "call_mismatch"]) },
) {
  override get message(): string {
    switch (this.reason) {
      case "call_mismatch":
        return "This approval does not match the displayed app call. Nothing was approved.";
      case "expired":
        return "This approval expired. Ask the agent to try again.";
      case "already_decided":
        return "This approval was already decided or used.";
      case "not_found":
        return "This approval no longer exists.";
    }
  }
}

export const AppActionApprovalSummary = Schema.Struct({
  id: Schema.String,
  headline: Schema.String,
  preCleared: Schema.optionalKey(Schema.Boolean),
});
export type AppActionApprovalSummary = typeof AppActionApprovalSummary.Type;
