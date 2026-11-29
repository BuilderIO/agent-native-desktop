import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** How far the browser's agent may go on a site. Unlisted sites ask. */
export const BrowserSitePolicy = Schema.Literals(["allow", "ask", "block"]);
export type BrowserSitePolicy = typeof BrowserSitePolicy.Type;

export const BrowserApprovalId = TrimmedNonEmptyString.pipe(Schema.brand("BrowserApprovalId"));
export type BrowserApprovalId = typeof BrowserApprovalId.Type;

/**
 * `site`: the agent wants to read or act on a site that asks first. `action`: one step that
 * submits, sends, buys or changes an account, which is answered every time. `credential`: fill
 * a saved login into the page; the agent never receives the values.
 */
export const BrowserApprovalKind = Schema.Literals(["site", "action", "credential"]);
export type BrowserApprovalKind = typeof BrowserApprovalKind.Type;

export const BrowserPendingApproval = Schema.Struct({
  approvalId: BrowserApprovalId,
  threadId: ThreadId,
  kind: BrowserApprovalKind,
  /** The site the step runs on, without `www.`. */
  site: Schema.String,
  /** One line the user reads before answering, such as `Click "Place order"`. Page text, so untrusted. */
  summary: Schema.String,
  /** The saved login the user is about to use, for `credential`: its label, never a secret. */
  detail: Schema.optional(Schema.String),
  requestedAt: Schema.String,
});
export type BrowserPendingApproval = typeof BrowserPendingApproval.Type;

/**
 * `allow`: this one step, or this chat for a site. `allowSite`: also remember the site as allowed.
 * `blockSite`: also remember the site as blocked. A step that submits is only ever `allow` or `deny`.
 */
export const BrowserApprovalDecision = Schema.Literals(["allow", "allowSite", "deny", "blockSite"]);
export type BrowserApprovalDecision = typeof BrowserApprovalDecision.Type;

export const BrowserApprovalState = Schema.Struct({
  pending: Schema.Array(BrowserPendingApproval),
});
export type BrowserApprovalState = typeof BrowserApprovalState.Type;

export const BrowserApprovalRespondInput = Schema.Struct({
  threadId: ThreadId,
  approvalId: BrowserApprovalId,
  decision: BrowserApprovalDecision,
});
export type BrowserApprovalRespondInput = typeof BrowserApprovalRespondInput.Type;

export class BrowserApprovalError extends Schema.TaggedError<BrowserApprovalError>()(
  "BrowserApprovalError",
  {
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}
