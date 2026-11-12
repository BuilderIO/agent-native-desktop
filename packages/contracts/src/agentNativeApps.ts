import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const AppActionApprovalId = TrimmedNonEmptyString.pipe(Schema.brand("AppActionApprovalId"));
export type AppActionApprovalId = typeof AppActionApprovalId.Type;

export const AppActionApprovalDecisionInput = Schema.Struct({
  threadId: ThreadId,
  id: AppActionApprovalId,
  app: TrimmedNonEmptyString,
  tool: TrimmedNonEmptyString,
  arguments: Schema.Unknown,
  decision: Schema.Literals(["approve", "deny"]),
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
