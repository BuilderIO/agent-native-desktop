import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ComputerUsePermissionState = Schema.Literals(["granted", "denied", "unknown"]);
export type ComputerUsePermissionState = typeof ComputerUsePermissionState.Type;

export const ComputerUsePermissions = Schema.Struct({
  accessibility: ComputerUsePermissionState,
  screenRecording: ComputerUsePermissionState,
});
export type ComputerUsePermissions = typeof ComputerUsePermissions.Type;

/**
 * `unsupported`: the OS has no accessibility adapter we ship. `unavailable`: the bundled
 * runtime could not be found or run, which is a broken install, not a permission problem.
 */
export const ComputerUseAvailability = Schema.Literals(["ready", "unsupported", "unavailable"]);
export type ComputerUseAvailability = typeof ComputerUseAvailability.Type;

export const ComputerUseStatus = Schema.Struct({
  /** The `enableComputerUse` setting. Off hides the tools from new sessions. */
  enabled: Schema.Boolean,
  availability: ComputerUseAvailability,
  platform: Schema.String,
  version: Schema.optional(Schema.String),
  permissions: ComputerUsePermissions,
});
export type ComputerUseStatus = typeof ComputerUseStatus.Type;

export const ComputerUseRequestId = TrimmedNonEmptyString.pipe(
  Schema.brand("ComputerUseRequestId"),
);
export type ComputerUseRequestId = typeof ComputerUseRequestId.Type;

/**
 * What the user is being asked about. `arm` is the first use in a thread; `action` is a single
 * step that can send, delete or spend something, which always needs its own answer.
 */
export const ComputerUseApprovalKind = Schema.Literals(["arm", "action"]);
export type ComputerUseApprovalKind = typeof ComputerUseApprovalKind.Type;

export const ComputerUsePendingApproval = Schema.Struct({
  requestId: ComputerUseRequestId,
  kind: ComputerUseApprovalKind,
  /** One line the user reads before answering, for example `Click "Send" in Messages`. */
  summary: Schema.String,
  requestedAt: Schema.String,
});
export type ComputerUsePendingApproval = typeof ComputerUsePendingApproval.Type;

/**
 * `idle`: armed, nothing running. `active`: the agent acted within the last few seconds.
 * `waiting`: blocked on `pending`. `stopped`: the user pressed Stop; the next action asks again.
 */
export const ComputerUseSessionStatus = Schema.Literals(["idle", "active", "waiting", "stopped"]);
export type ComputerUseSessionStatus = typeof ComputerUseSessionStatus.Type;

export const ComputerUseSession = Schema.Struct({
  threadId: ThreadId,
  status: ComputerUseSessionStatus,
  armed: Schema.Boolean,
  actionCount: Schema.Int,
  lastActionAt: Schema.NullOr(Schema.String),
  /** Short label of the last step, with no typed text or secrets. */
  lastAction: Schema.NullOr(Schema.String),
  app: Schema.NullOr(Schema.String),
  /** Increases when a new frame is ready; clients refetch the frame only when it changes. */
  frameSeq: Schema.Int,
  pending: Schema.NullOr(ComputerUsePendingApproval),
});
export type ComputerUseSession = typeof ComputerUseSession.Type;

export const ComputerUseState = Schema.Struct({
  status: ComputerUseStatus,
  sessions: Schema.Array(ComputerUseSession),
});
export type ComputerUseState = typeof ComputerUseState.Type;

export const ComputerUseThreadInput = Schema.Struct({ threadId: ThreadId });
export type ComputerUseThreadInput = typeof ComputerUseThreadInput.Type;

export const ComputerUseRespondInput = Schema.Struct({
  threadId: ThreadId,
  requestId: ComputerUseRequestId,
  decision: Schema.Literals(["allow", "deny"]),
});
export type ComputerUseRespondInput = typeof ComputerUseRespondInput.Type;

export class ComputerUseError extends Schema.TaggedError<ComputerUseError>()("ComputerUseError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason;
  }
}

/** Frames are small JPEGs fetched over HTTP, never carried on the RPC socket. */
export const COMPUTER_USE_FRAME_ROUTE = "/api/computer-use/frame";
