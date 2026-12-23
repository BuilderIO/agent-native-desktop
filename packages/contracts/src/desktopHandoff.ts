import * as Schema from "effect/Schema";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const DESKTOP_HANDOFF_WS_METHODS = {
  desktopHandoffPhoneRequest: "desktopHandoff.phoneRequest",
  desktopHandoffEditApp: "desktopHandoff.editApp",
  desktopHandoffOpenApp: "desktopHandoff.openApp",
  desktopHandoffCloseApp: "desktopHandoff.closeApp",
  desktopHandoffGetStatus: "desktopHandoff.getStatus",
  desktopHandoffSubscribe: "desktopHandoff.subscribe",
  desktopHandoffGetReview: "desktopHandoff.getReview",
  desktopHandoffRequest: "desktopHandoff.request",
  desktopHandoffCancel: "desktopHandoff.cancel",
} as const;

/** Lowercase catalog slug or 64-hex catalog mod digest; never a filesystem path or command. */
export const DesktopHandoffTargetId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$|^[a-f0-9]{64}$/),
  Schema.isMaxLength(80),
);
export type DesktopHandoffTargetId = typeof DesktopHandoffTargetId.Type;

export const DesktopHandoffReviewDigest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
export type DesktopHandoffReviewDigest = typeof DesktopHandoffReviewDigest.Type;

export const DesktopHandoffTargetKind = Schema.Literals(["app", "t3_mod", "editor_source"]);
export type DesktopHandoffTargetKind = typeof DesktopHandoffTargetKind.Type;

export const DesktopHandoffReviewTargetKind = Schema.Literals(["t3_mod", "editor_source"]);
export type DesktopHandoffReviewTargetKind = typeof DesktopHandoffReviewTargetKind.Type;

export const DesktopHandoffAction = Schema.Literals(["install", "keep", "discard", "rollback"]);
export type DesktopHandoffAction = typeof DesktopHandoffAction.Type;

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

export const PhoneApp = Schema.Struct({
  canEdit: Schema.optionalKey(Schema.Boolean),
  id: DesktopHandoffTargetId,
  /** The app calls a service on the Mac, so a copy of its files alone cannot run it. */
  needsMac: Schema.optionalKey(Schema.Boolean),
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

// The Mac owns the app, workspace and model. A paired client can only ask for a normal chat turn.
export const EditPhoneApp = Schema.Struct({
  id: DesktopHandoffTargetId,
  version: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(8000)),
  requestId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  threadId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  viewport: Schema.optionalKey(PhoneViewport),
});
export type EditPhoneApp = typeof EditPhoneApp.Type;
export const PhoneAppChat = Schema.Struct({
  threadId: TrimmedNonEmptyString,
  messageId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PhoneAppChat = typeof PhoneAppChat.Type;

const requestId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export const PhoneMod = Schema.Struct({
  id: TrimmedNonEmptyString,
  appId: DesktopHandoffTargetId,
  appName: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
  version: TrimmedNonEmptyString,
  patchDigest: DesktopHandoffReviewDigest,
  installed: Schema.Boolean,
  access: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PhoneMod = typeof PhoneMod.Type;
export const PhoneRequestInput = Schema.Union([
  Schema.Struct({
    requestId,
    action: Schema.Literals(["apply", "undo"]),
    id: DesktopHandoffTargetId,
    version: PhoneMod.fields.version,
    modId: PhoneMod.fields.id,
    patchDigest: PhoneMod.fields.patchDigest,
  }),
  Schema.Struct({ ...EditPhoneApp.fields, requestId, action: Schema.Literal("edit") }),
  Schema.Struct({
    requestId,
    action: Schema.Literal("confirm"),
    digest: DesktopHandoffReviewDigest,
  }),
  Schema.Struct({ requestId, action: Schema.Literal("stop") }),
]);
export type PhoneRequestInput = typeof PhoneRequestInput.Type;
export const PhoneRequest = Schema.Struct({
  modId: Schema.optionalKey(Schema.String),
  mod: Schema.optionalKey(PhoneMod),
  prompt: Schema.optionalKey(Schema.String),
  requestId,
  id: DesktopHandoffTargetId,
  version: TrimmedNonEmptyString,
  messageId: TrimmedNonEmptyString,
  threadId: Schema.optionalKey(TrimmedNonEmptyString),
  runId: Schema.optionalKey(TrimmedNonEmptyString),
  state: Schema.Literals([
    "working",
    "needs_setup",
    "question",
    "saved",
    "not_saved",
    "failed",
    "stopped",
    "busy",
  ]),
  reason: Schema.optionalKey(Schema.String),
  savedVersion: Schema.optionalKey(TrimmedNonEmptyString),
  setup: Schema.optionalKey(
    Schema.Struct({
      tools: Schema.Array(Schema.String),
      dependencies: Schema.optionalKey(Schema.Boolean),
      downloadBytes: Schema.Number,
      digest: DesktopHandoffReviewDigest,
    }),
  ),
});
export type PhoneRequest = typeof PhoneRequest.Type;
export const PhoneProgress = Schema.Struct({
  threadId: TrimmedNonEmptyString,
  runId: Schema.optionalKey(TrimmedNonEmptyString),
  state: PhoneRequest.fields.state,
  reason: Schema.optionalKey(Schema.String),
});
export type PhoneProgress = typeof PhoneProgress.Type;
export const PhoneDispatch = Schema.Struct({
  mod: Schema.optionalKey(PhoneMod),
  ...EditPhoneApp.fields,
  messageId: TrimmedNonEmptyString,
  action: Schema.Literals(["send", "recover", "stop"]),
});
export type PhoneDispatch = typeof PhoneDispatch.Type;
export const ClosePhoneApp = Schema.Struct({ launchId: TrimmedNonEmptyString });
export type ClosePhoneApp = typeof ClosePhoneApp.Type;
export const PhoneAppLaunch = Schema.Struct({
  launchId: Schema.String,
  /** This Mac can end the launch when the phone closes the app. */
  closable: Schema.optionalKey(Schema.Boolean),
});
export type PhoneAppLaunch = typeof PhoneAppLaunch.Type;

export const DesktopHandoffSnapshot = Schema.Struct({
  available: Schema.Boolean,
  macOnly: Schema.optionalKey(Schema.Boolean),
  phoneMods: Schema.optionalKey(Schema.Array(PhoneMod)),
  phoneRequests: Schema.optionalKey(Schema.Array(PhoneRequest)),
  phoneRequestError: Schema.optionalKey(Schema.String),
  phoneApps: Schema.optionalKey(Schema.Array(PhoneApp)),
  /** Installed on the Mac but never customized, so there is nothing to open on a phone yet. */
  customizableApps: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: DesktopHandoffTargetId, name: TrimmedNonEmptyString })),
  ),
  /** Keep the phone's last known copy of each app the Mac could not read. */
  unreadablePhoneAppIds: Schema.optionalKey(Schema.Array(DesktopHandoffTargetId)),
  hostName: Schema.optionalKey(TrimmedNonEmptyString),
  packages: Schema.Array(DesktopHandoffPackageItem),
  editors: Schema.Array(DesktopHandoffEditorItem),
  t3: DesktopHandoffT3Status,
  activeRequest: Schema.optionalKey(DesktopHandoffRequestState),
  lastRequest: Schema.optionalKey(DesktopHandoffRequestState),
  updatedAt: Schema.Number,
});
export type DesktopHandoffSnapshot = typeof DesktopHandoffSnapshot.Type;

export const DesktopHandoffRequestInput = Schema.Struct({
  targetKind: DesktopHandoffTargetKind,
  targetId: DesktopHandoffTargetId,
  action: DesktopHandoffAction,
  expectedReviewDigest: Schema.optionalKey(DesktopHandoffReviewDigest),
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
        return "Another Mac handoff request is already in progress.";
      case "not_found":
        return "The requested app or mod is not in the paired Mac catalog.";
      case "review_mismatch":
        return "The changes on the paired Mac changed since your review. Review them again before keeping.";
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
  phoneResult: Schema.optionalKey(PhoneRequest),

  requests: Schema.optionalKey(
    Schema.Array(Schema.Struct({ session: TrimmedNonEmptyString, request: PhoneRequest })),
  ),
});
export type DesktopHandoffStatusReport = typeof DesktopHandoffStatusReport.Type;

export const DesktopHandoffReviewReport = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("desktopHandoffReview"),
  queryId: TrimmedNonEmptyString,
  checkAccess: Schema.optionalKey(TrimmedNonEmptyString),
  review: Schema.optionalKey(DesktopHandoffReviewSummary),
  errorReason: Schema.optionalKey(DesktopHandoffErrorReason),
  errorMessage: Schema.optionalKey(Schema.String),
});
export type DesktopHandoffReviewReport = typeof DesktopHandoffReviewReport.Type;

export const DesktopTelemetryQueryHandoffStatus = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("queryDesktopHandoffStatus"),
  close: Schema.optionalKey(
    Schema.Struct({ channel: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/)) }),
  ),
  edit: Schema.optionalKey(
    Schema.Struct({ session: TrimmedNonEmptyString, input: PhoneRequestInput }),
  ),
  access: Schema.optionalKey(Schema.Struct({ allowed: Schema.Boolean })),
  removed: Schema.optionalKey(TrimmedNonEmptyString),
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
  targetKind: DesktopHandoffTargetKind,
  targetId: DesktopHandoffTargetId,
  action: DesktopHandoffAction,
  expectedReviewDigest: Schema.optionalKey(DesktopHandoffReviewDigest),
});
export type DesktopTelemetryRequestHandoff = typeof DesktopTelemetryRequestHandoff.Type;

export const DesktopTelemetryCancelHandoff = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("cancelDesktopHandoff"),
  requestId: TrimmedNonEmptyString,
});
export type DesktopTelemetryCancelHandoff = typeof DesktopTelemetryCancelHandoff.Type;
