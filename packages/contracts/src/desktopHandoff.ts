import * as Schema from "effect/Schema";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const DESKTOP_HANDOFF_WS_METHODS = {
  desktopHandoffEditApp: "desktopHandoff.editApp",
  desktopHandoffOpenApp: "desktopHandoff.openApp",
  desktopHandoffGetStatus: "desktopHandoff.getStatus",
  desktopHandoffSubscribe: "desktopHandoff.subscribe",
  desktopHandoffGetReview: "desktopHandoff.getReview",
  desktopHandoffPrepareApproval: "desktopHandoff.prepareApproval",
  desktopHandoffRequest: "desktopHandoff.request",
  desktopHandoffCancel: "desktopHandoff.cancel",
} as const;

/** Lowercase catalog slug or 64-hex catalog mod digest; never a path or command. */
export const DesktopHandoffTargetId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$|^[a-f0-9]{64}$/),
  Schema.isMaxLength(80),
);
export type DesktopHandoffTargetId = typeof DesktopHandoffTargetId.Type;

/** Reviewed mod identifier (`app:sha256`), carried only in newer optional snapshot fields and inputs. */
export const DesktopHandoffReviewedModId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,30}:[a-f0-9]{64}$/),
  Schema.isMaxLength(120),
);
export type DesktopHandoffReviewedModId = typeof DesktopHandoffReviewedModId.Type;

export const DesktopHandoffModTargetId = Schema.Union([
  DesktopHandoffTargetId,
  DesktopHandoffReviewedModId,
]);
export type DesktopHandoffModTargetId = typeof DesktopHandoffModTargetId.Type;

export const DesktopHandoffReviewDigest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
export type DesktopHandoffReviewDigest = typeof DesktopHandoffReviewDigest.Type;

export const DesktopHandoffTargetKind = Schema.Literals(["app", "t3_mod", "editor_source"]);
export type DesktopHandoffTargetKind = typeof DesktopHandoffTargetKind.Type;

export const DesktopHandoffModTargetKind = Schema.Literals([
  "app",
  "t3_mod",
  "editor_source",
  "reviewed_mod",
]);
export type DesktopHandoffModTargetKind = typeof DesktopHandoffModTargetKind.Type;

export const DesktopHandoffReviewTargetKind = Schema.Literals(["t3_mod", "editor_source"]);
export type DesktopHandoffReviewTargetKind = typeof DesktopHandoffReviewTargetKind.Type;

export const DesktopHandoffAction = Schema.Literals(["install", "keep", "discard", "rollback"]);
export type DesktopHandoffAction = typeof DesktopHandoffAction.Type;

export const DesktopHandoffModAction = Schema.Literals([
  "install",
  "keep",
  "discard",
  "rollback",
  "setup",
]);
export type DesktopHandoffModAction = typeof DesktopHandoffModAction.Type;

export const DesktopHandoffRequestStage = Schema.Literals([
  "awaiting_approval",
  "running",
  "ready_for_review",
  "completed",
  "declined",
  "cancelled",
  "failed",
]);
export type DesktopHandoffRequestStage = typeof DesktopHandoffRequestStage.Type;

export const DesktopHandoffPackageItem = Schema.Struct({
  id: DesktopHandoffTargetId,
  name: TrimmedNonEmptyString,
  catalogVersion: TrimmedNonEmptyString,
  installedVersion: Schema.optionalKey(TrimmedNonEmptyString),
  previousVersion: Schema.optionalKey(TrimmedNonEmptyString),
  canRollback: Schema.Boolean,
  rollbackBlockedReason: Schema.optionalKey(Schema.String),
  sourceVersion: Schema.optionalKey(TrimmedNonEmptyString),
  sourceEditable: Schema.Boolean,
});
export type DesktopHandoffPackageItem = typeof DesktopHandoffPackageItem.Type;

export const DesktopHandoffEditorItem = Schema.Struct({
  id: DesktopHandoffTargetId,
  name: TrimmedNonEmptyString,
  version: TrimmedNonEmptyString,
  activeVersion: Schema.optionalKey(TrimmedNonEmptyString),
  prepared: Schema.Boolean,
  saved: Schema.Boolean,
  previewing: Schema.Boolean,
  building: Schema.Boolean,
  canRollback: Schema.Boolean,
  rollbackUnavailableReason: Schema.optionalKey(Schema.String),
});
export type DesktopHandoffEditorItem = typeof DesktopHandoffEditorItem.Type;

export const DesktopHandoffT3ModItem = Schema.Struct({
  id: DesktopHandoffTargetId,
  name: TrimmedNonEmptyString,
  instructions: Schema.String.check(Schema.isMaxLength(1000)),
  installed: Schema.Boolean,
});
export type DesktopHandoffT3ModItem = typeof DesktopHandoffT3ModItem.Type;

export const DesktopHandoffT3Status = Schema.Struct({
  supported: Schema.Boolean,
  prepared: Schema.Boolean,
  saved: Schema.Boolean,
  previewing: Schema.Boolean,
  updating: Schema.Boolean,
  canRollback: Schema.Boolean,
  updatePending: Schema.optionalKey(Schema.Boolean),
  updateError: Schema.optionalKey(Schema.String),
  mods: Schema.Array(DesktopHandoffT3ModItem),
});
export type DesktopHandoffT3Status = typeof DesktopHandoffT3Status.Type;

export const DesktopHandoffReviewSummary = Schema.Struct({
  targetKind: DesktopHandoffReviewTargetKind,
  targetId: DesktopHandoffTargetId,
  targetName: TrimmedNonEmptyString,
  reviewDigest: DesktopHandoffReviewDigest,
  files: Schema.Array(Schema.String),
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  diffExcerpt: Schema.String.check(Schema.isMaxLength(24_000)),
  truncated: Schema.Boolean,
});
export type DesktopHandoffReviewSummary = typeof DesktopHandoffReviewSummary.Type;

export const DesktopHandoffRequestState = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  targetKind: DesktopHandoffTargetKind,
  targetId: DesktopHandoffTargetId,
  targetName: TrimmedNonEmptyString,
  action: DesktopHandoffAction,
  stage: DesktopHandoffRequestStage,
  message: Schema.optionalKey(Schema.String),
  updatedAt: Schema.Number,
  /** SHA-256 digest of the reviewed patch when ready_for_review; never carries raw patch text. */
  reviewDigest: Schema.optionalKey(DesktopHandoffReviewDigest),
});
export type DesktopHandoffRequestState = typeof DesktopHandoffRequestState.Type;

/** Newer reviewed-mod and setup request state stored in optional snapshot fields so older phones keep decoding. */
export const DesktopHandoffModRequestState = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  targetKind: DesktopHandoffModTargetKind,
  targetId: DesktopHandoffModTargetId,
  targetName: TrimmedNonEmptyString,
  action: DesktopHandoffModAction,
  stage: DesktopHandoffRequestStage,
  message: Schema.optionalKey(Schema.String),
  updatedAt: Schema.Number,
  reviewDigest: Schema.optionalKey(DesktopHandoffReviewDigest),
});
export type DesktopHandoffModRequestState = typeof DesktopHandoffModRequestState.Type;

export const PhoneApp = Schema.Struct({
  canEdit: Schema.optionalKey(Schema.Boolean),
  needsMac: Schema.optionalKey(Schema.Boolean),
  savedByMessageId: Schema.optionalKey(TrimmedNonEmptyString),
  id: DesktopHandoffTargetId,
  name: TrimmedNonEmptyString,
  version: TrimmedNonEmptyString,
});
export type PhoneApp = typeof PhoneApp.Type;

export const OpenPhoneApp = Schema.Struct({
  id: DesktopHandoffTargetId,
  version: TrimmedNonEmptyString,
});
export type OpenPhoneApp = typeof OpenPhoneApp.Type;

export const PhoneViewport = Schema.Struct({
  theme: Schema.Literals(["light", "dark"]),
  width: Schema.Number.check(
    Schema.isFinite(),
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(4096),
  ),
  height: Schema.Number.check(
    Schema.isFinite(),
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(4096),
  ),
});
export type PhoneViewport = typeof PhoneViewport.Type;

export const PhoneSetupPlan = Schema.Struct({
  appId: DesktopHandoffTargetId,
  appName: TrimmedNonEmptyString,
  baseVersion: TrimmedNonEmptyString,
  tools: Schema.Array(TrimmedNonEmptyString),
  downloadBytes: NonNegativeInt,
  diskGB: NonNegativeInt,
  planDigest: DesktopHandoffReviewDigest,
  approvalId: Schema.optionalKey(TrimmedNonEmptyString),
  requiresMacApproval: Schema.Boolean,
});
export type PhoneSetupPlan = typeof PhoneSetupPlan.Type;

// The Mac owns the app, workspace and model. A paired client can only ask for a normal chat turn.
export const EditPhoneApp = Schema.Struct({
  id: DesktopHandoffTargetId,
  version: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(8000)),
  requestId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  threadId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  viewport: Schema.optionalKey(PhoneViewport),
  approvalId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  /** Set by phones that decode setupPlan responses; older phones receive a legacy error instead. */
  supportsSetupPlan: Schema.optionalKey(Schema.Boolean),
});
export type EditPhoneApp = typeof EditPhoneApp.Type;
export const PhoneAppChat = Schema.Struct({
  threadId: Schema.optionalKey(TrimmedNonEmptyString),
  messageId: Schema.optionalKey(TrimmedNonEmptyString),
  setupPlan: Schema.optionalKey(PhoneSetupPlan),
});
export type PhoneAppChat = typeof PhoneAppChat.Type;

export const PhoneAppLaunch = Schema.Struct({ launchId: Schema.String });
export type PhoneAppLaunch = typeof PhoneAppLaunch.Type;

export const DesktopHandoffReviewedMod = Schema.Struct({
  id: DesktopHandoffModTargetId,
  appId: DesktopHandoffTargetId,
  appName: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.String.check(Schema.isMaxLength(1000)),
  baseVersion: TrimmedNonEmptyString,
  modVersion: DesktopHandoffReviewDigest,
  installed: Schema.Boolean,
  canUndo: Schema.Boolean,
  widensPermissions: Schema.Boolean,
  permissionsSummary: Schema.optionalKey(Schema.String),
  setupGB: Schema.optionalKey(NonNegativeInt),
  disabledReason: Schema.optionalKey(Schema.String),
});
export type DesktopHandoffReviewedMod = typeof DesktopHandoffReviewedMod.Type;

export const DesktopHandoffPrepareApprovalInput = Schema.Struct({
  kind: Schema.Literals(["mod_apply", "mod_undo"]),
  appId: DesktopHandoffTargetId,
  modId: DesktopHandoffModTargetId,
  baseVersion: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export type DesktopHandoffPrepareApprovalInput = typeof DesktopHandoffPrepareApprovalInput.Type;

export const DesktopHandoffApprovalChallenge = Schema.Struct({
  kind: Schema.Literals(["mod_apply", "mod_undo"]),
  appId: DesktopHandoffTargetId,
  appName: TrimmedNonEmptyString,
  modId: DesktopHandoffModTargetId,
  modName: TrimmedNonEmptyString,
  description: Schema.String.check(Schema.isMaxLength(1000)),
  baseVersion: TrimmedNonEmptyString,
  modVersion: DesktopHandoffReviewDigest,
  widensPermissions: Schema.Boolean,
  permissionsSummary: Schema.optionalKey(Schema.String),
  canApproveOnPhone: Schema.Boolean,
  macApprovalReason: Schema.optionalKey(Schema.String),
  approvalId: Schema.optionalKey(TrimmedNonEmptyString),
  expiresAt: Schema.optionalKey(Schema.Number),
  setupGB: Schema.optionalKey(NonNegativeInt),
});
export type DesktopHandoffApprovalChallenge = typeof DesktopHandoffApprovalChallenge.Type;

export const DesktopHandoffVerifiedApproval = Schema.Struct({
  approvalId: TrimmedNonEmptyString,
  sessionId: TrimmedNonEmptyString,
  appId: DesktopHandoffTargetId,
  modId: DesktopHandoffModTargetId,
  modVersion: DesktopHandoffReviewDigest,
  baseVersion: TrimmedNonEmptyString,
  expiresAt: Schema.Number,
});
export type DesktopHandoffVerifiedApproval = typeof DesktopHandoffVerifiedApproval.Type;

export const DesktopHandoffSnapshot = Schema.Struct({
  available: Schema.Boolean,
  phoneApps: Schema.optionalKey(Schema.Array(PhoneApp)),
  reviewedMods: Schema.optionalKey(Schema.Array(DesktopHandoffReviewedMod)),
  pushesUpdates: Schema.optionalKey(Schema.Boolean),
  phoneApprovalAllowed: Schema.optionalKey(Schema.Boolean),
  hostName: Schema.optionalKey(TrimmedNonEmptyString),
  packages: Schema.Array(DesktopHandoffPackageItem),
  editors: Schema.Array(DesktopHandoffEditorItem),
  t3: DesktopHandoffT3Status,
  activeRequest: Schema.optionalKey(DesktopHandoffRequestState),
  lastRequest: Schema.optionalKey(DesktopHandoffRequestState),
  /** Reviewed-mod and setup requests kept separate so older phones never reject the snapshot. */
  activeModRequest: Schema.optionalKey(DesktopHandoffModRequestState),
  lastModRequest: Schema.optionalKey(DesktopHandoffModRequestState),
  updatedAt: Schema.Number,
});
export type DesktopHandoffSnapshot = typeof DesktopHandoffSnapshot.Type;

export const DesktopHandoffRequestInput = Schema.Struct({
  targetKind: DesktopHandoffModTargetKind,
  targetId: DesktopHandoffModTargetId,
  action: DesktopHandoffModAction,
  expectedReviewDigest: Schema.optionalKey(DesktopHandoffReviewDigest),
  appId: Schema.optionalKey(DesktopHandoffTargetId),
  baseVersion: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  modVersion: Schema.optionalKey(DesktopHandoffReviewDigest),
  approvalId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
});
export type DesktopHandoffRequestInput = typeof DesktopHandoffRequestInput.Type;

export const DesktopHandoffCancelInput = Schema.Struct({
  requestId: TrimmedNonEmptyString,
});
export type DesktopHandoffCancelInput = typeof DesktopHandoffCancelInput.Type;

export const DesktopHandoffCancelResult = Schema.Struct({
  cancelled: Schema.Boolean,
});
export type DesktopHandoffCancelResult = typeof DesktopHandoffCancelResult.Type;

export const DesktopHandoffReviewInput = Schema.Struct({
  targetKind: DesktopHandoffReviewTargetKind,
  targetId: DesktopHandoffTargetId,
});
export type DesktopHandoffReviewInput = typeof DesktopHandoffReviewInput.Type;

export const DesktopHandoffErrorReason = Schema.Literals([
  "unavailable",
  "unsupported",
  "busy",
  "not_found",
  "review_mismatch",
  "version_changed",
  "needs_auto_mode",
  "approval_invalid",
  "approval_expired",
  "approval_mismatch",
  "insufficient_scope",
  "declined",
  "cancelled",
  "timeout",
  "failed",
]);
export type DesktopHandoffErrorReason = typeof DesktopHandoffErrorReason.Type;

export class DesktopHandoffError extends Schema.TaggedError<DesktopHandoffError>()(
  "DesktopHandoffError",
  {
    reason: DesktopHandoffErrorReason,
    detail: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    if (this.detail && this.detail.trim().length > 0) return this.detail;
    switch (this.reason) {
      case "unavailable":
        return "Paired Mac handoff is unavailable on this environment.";
      case "unsupported":
        return "This action is not supported on the paired Mac.";
      case "busy":
        return "Another change is already in progress on the paired Mac.";
      case "not_found":
        return "The requested app or mod is not in the paired Mac catalog.";
      case "review_mismatch":
        return "The changes on the paired Mac changed since your review. Review them again before keeping.";
      case "version_changed":
        return "A newer version of this app was saved on your Mac. Reopen it before continuing.";
      case "needs_auto_mode":
        return "Switch Agent Native on your Mac to Auto mode to edit from your phone.";
      case "approval_invalid":
        return "This confirmation is no longer valid. Review and confirm again.";
      case "approval_expired":
        return "This confirmation expired. Review and confirm again.";
      case "approval_mismatch":
        return "The app or mod changed before your confirmation could run. Review and confirm again.";
      case "insufficient_scope":
        return "This device needs full access to confirm changes here. Confirm on your Mac instead.";
      case "declined":
        return "The request was declined on the paired Mac.";
      case "cancelled":
        return "The handoff request was cancelled.";
      case "timeout":
        return "The paired Mac did not respond in time.";
      case "failed":
        return "The Mac handoff request failed.";
    }
  }
}

export const DesktopHandoffStatusReport = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("desktopHandoffStatus"),
  queryId: Schema.optionalKey(TrimmedNonEmptyString),
  snapshot: DesktopHandoffSnapshot,
  opened: Schema.optionalKey(Schema.Boolean),
  chat: Schema.optionalKey(PhoneAppChat),
  editError: Schema.optionalKey(
    Schema.Struct({
      reason: DesktopHandoffErrorReason,
      detail: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type DesktopHandoffStatusReport = typeof DesktopHandoffStatusReport.Type;

export const DesktopHandoffReviewReport = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("desktopHandoffReview"),
  queryId: TrimmedNonEmptyString,
  review: Schema.optionalKey(DesktopHandoffReviewSummary),
  errorReason: Schema.optionalKey(DesktopHandoffErrorReason),
  errorMessage: Schema.optionalKey(Schema.String),
});
export type DesktopHandoffReviewReport = typeof DesktopHandoffReviewReport.Type;

export const DesktopTelemetryEditPhoneApp = Schema.Struct({
  ...EditPhoneApp.fields,
  approvedSetup: Schema.optionalKey(
    Schema.Struct({
      token: TrimmedNonEmptyString,
      sessionId: TrimmedNonEmptyString,
      requestId: TrimmedNonEmptyString,
      appId: DesktopHandoffTargetId,
      baseVersion: TrimmedNonEmptyString,
      planDigest: DesktopHandoffReviewDigest,
      expiresAt: Schema.Number,
    }),
  ),
  canApproveOnPhone: Schema.optionalKey(Schema.Boolean),
});
export type DesktopTelemetryEditPhoneApp = typeof DesktopTelemetryEditPhoneApp.Type;

export const DesktopTelemetryQueryHandoffStatus = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("queryDesktopHandoffStatus"),
  edit: Schema.optionalKey(DesktopTelemetryEditPhoneApp),
  open: Schema.optionalKey(
    Schema.Struct({
      ...OpenPhoneApp.fields,
      channel: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/)),
    }),
  ),
  queryId: TrimmedNonEmptyString,
});
export type DesktopTelemetryQueryHandoffStatus = typeof DesktopTelemetryQueryHandoffStatus.Type;

export const DesktopTelemetryQueryHandoffReview = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("queryDesktopHandoffReview"),
  queryId: TrimmedNonEmptyString,
  targetKind: DesktopHandoffReviewTargetKind,
  targetId: DesktopHandoffTargetId,
});
export type DesktopTelemetryQueryHandoffReview = typeof DesktopTelemetryQueryHandoffReview.Type;

export const DesktopTelemetryRequestHandoff = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("requestDesktopHandoff"),
  requestId: TrimmedNonEmptyString,
  targetKind: DesktopHandoffModTargetKind,
  targetId: DesktopHandoffModTargetId,
  action: DesktopHandoffModAction,
  expectedReviewDigest: Schema.optionalKey(DesktopHandoffReviewDigest),
  appId: Schema.optionalKey(DesktopHandoffTargetId),
  baseVersion: Schema.optionalKey(TrimmedNonEmptyString),
  modVersion: Schema.optionalKey(DesktopHandoffReviewDigest),
  /** Server-authored only after validating a single-use approval and live full-access session. */
  phoneApproved: Schema.optionalKey(DesktopHandoffVerifiedApproval),
});
export type DesktopTelemetryRequestHandoff = typeof DesktopTelemetryRequestHandoff.Type;

export const DesktopTelemetryCancelHandoff = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("cancelDesktopHandoff"),
  requestId: TrimmedNonEmptyString,
  /** When set, immediately revokes all pending phone approvals belonging to this session on the Mac. */
  revokeSessionId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type DesktopTelemetryCancelHandoff = typeof DesktopTelemetryCancelHandoff.Type;
