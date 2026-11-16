import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const TURN_GRANT_ALLOWLIST = [
  { app: "calendar", basePath: "/calendar-2", tools: ["list-events", "manage-event"] },
  {
    app: "mail",
    basePath: "/mail-2",
    tools: [
      "manage-gmail-draft",
      "manage-gmail-thread",
      "send-gmail-message",
      "get-mail-split-config",
      "read-mail-thread",
      "update-mail-split-config",
    ],
  },
] as const;

export function isTurnGrantApp(app: string, baseUrl?: string): boolean {
  const policy = TURN_GRANT_ALLOWLIST.find((entry) => entry.app === app);
  if (!policy) return false;
  // Review records lack a configured base URL, so clients require a click for every deployment.
  if (baseUrl === undefined) return true;
  return URL.canParse(baseUrl) && new URL(baseUrl).pathname.endsWith(policy.basePath);
}

export function isWorkspaceAppApprovalUrl(baseUrl: string, reviewUrl: string): boolean {
  try {
    const base = new URL(baseUrl);
    const review = new URL(reviewUrl);
    // Compare the raw path too: URL parsing removes dot segments and converts backslashes.
    const rawPath = /^https?:\/\/[^/?#\\@]+(\/[^?#\\]*)$/.exec(reviewUrl)?.[1];
    const prefix = `${base.pathname.replace(/\/$/, "")}/mcp/approvals/`;
    return (
      (base.protocol === "https:" || base.protocol === "http:") &&
      review.origin === base.origin &&
      !review.username &&
      !review.password &&
      !base.username &&
      !base.password &&
      !/[\x00-\x20\x7f%?#]/.test(reviewUrl) &&
      rawPath === review.pathname &&
      review.pathname.startsWith(prefix) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        review.pathname.slice(prefix.length),
      )
    );
  } catch {
    return false;
  }
}

export const AppUpdateSuggestion = Schema.Struct({
  label: Schema.String.check(Schema.isMaxLength(60), Schema.isPattern(/^Add [^\r\n]+\?$/)),
  prompt: Schema.String.check(Schema.isMaxLength(300), Schema.isPattern(/\S/)),
});
export type AppUpdateSuggestion = typeof AppUpdateSuggestion.Type;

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

export function isPreClearedAppReview(request: PendingAppActionApproval): boolean {
  return (
    request.kind === "app_review" && request.preCleared === true && !isTurnGrantApp(request.app)
  );
}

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

export const WorkspaceAppPaneInput = Schema.Struct({
  operation: Schema.optional(Schema.Literals(["mintTurnGrant", "readContext", "claimTab"])),
  toolDone: Schema.optional(Schema.String),
  refreshPath: Schema.optional(Schema.String),
  app: Schema.String,
  baseUrl: Schema.String,
  path: Schema.optional(Schema.String),
  click: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  /** The pane is only being shown: return once the route is confirmed, after a short settle. */
  show: Schema.optional(Schema.Boolean),
});
export type WorkspaceAppPaneInput = typeof WorkspaceAppPaneInput.Type;

export const WorkspaceAppTurnGrantResult = Schema.Union([
  Schema.Struct({
    grantId: Schema.String.check(Schema.isTrimmed(), Schema.isPattern(/^[\x21-\x7E]{1,512}$/)),
  }),
  Schema.Struct({ code: Schema.Literals(["pane_not_available", "sign_in_required"]) }),
  Schema.Struct({
    code: Schema.Literal("mint_refused"),
    httpStatus: Schema.optionalKey(Schema.Number),
  }),
]);
export type WorkspaceAppTurnGrantResult = typeof WorkspaceAppTurnGrantResult.Type;

/** The pane's own browser tab, made the app's most recently used one so tab-scoped actions reach it. */
export const WorkspaceAppTabClaimResult = Schema.Union([
  Schema.Struct({ tabId: Schema.String }),
  Schema.Struct({
    code: Schema.Literals(["pane_not_available", "sign_in_required", "claim_refused"]),
  }),
]);
export type WorkspaceAppTabClaimResult = typeof WorkspaceAppTabClaimResult.Type;

export const WorkspaceAppPaneContext = Schema.Struct({
  calendarId: Schema.optionalKey(Schema.String),
  accountEmail: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
  teamId: Schema.optionalKey(Schema.String),
});
export type WorkspaceAppPaneContext = typeof WorkspaceAppPaneContext.Type;

export const WorkspaceAppPaneResult = Schema.Union([
  Schema.Struct({
    app: Schema.String,
    url: Schema.String,
    title: Schema.String,
    screen: Schema.String,
    note: Schema.optionalKey(Schema.String),
    context: Schema.optionalKey(WorkspaceAppPaneContext),
  }),
  Schema.Struct({
    app: Schema.String,
    status: Schema.Literal("error"),
    code: Schema.Literals([
      "pane_not_available",
      "navigation_failed",
      "sign_in_required",
      "invalid_request",
    ]),
    message: Schema.String,
  }),
]);
export type WorkspaceAppPaneResult = typeof WorkspaceAppPaneResult.Type;

/** Sent while the agent turn starts; the hosted route action reads only these three fields. */
export const AppIntentRouteInput = Schema.Struct({
  threadId: ThreadId,
  message: Schema.String.check(Schema.isMaxLength(4000)),
  openApp: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  previousTurn: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
});
export type AppIntentRouteInput = typeof AppIntentRouteInput.Type;

/** `app` is an installed app id, or "none" when the message needs no app. */
export const AppIntentRouteResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ok"),
    app: Schema.String,
    provider: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    cached: Schema.optional(Schema.Boolean),
    latencyMs: Schema.optional(Schema.Number),
  }),
  Schema.Struct({
    status: Schema.Literals(["not_configured", "failed"]),
    reason: Schema.String,
    /** Dispatch's sign-in page, when the desktop can approve it with the person's own session. */
    approvalUrl: Schema.optional(Schema.String),
  }),
]);
export type AppIntentRouteResult = typeof AppIntentRouteResult.Type;
