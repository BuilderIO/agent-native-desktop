import * as Schema from "effect/Schema";

import { RunId, ThreadId, TurnItemId } from "./baseSchemas.ts";

export const AgentFeedbackKind = Schema.Literals([
  "bug",
  "confusing",
  "missing_capability",
  "wrong_docs",
  "other",
]);

/** Built by the server from the thread's stored items; the agent never writes it. */
export const AgentFeedbackTrace = Schema.Struct({
  turns: Schema.Int,
  textTurns: Schema.Int,
  /** A cap dropped an entry or cut or dropped a message text. */
  truncated: Schema.Boolean,
  entries: Schema.Array(
    Schema.Struct({
      turn: Schema.Int,
      type: Schema.Literals(["user", "assistant", "tool"]),
      tool: Schema.optionalKey(Schema.String),
      outcome: Schema.optionalKey(Schema.Literals(["ok", "error", "unfinished"])),
      durationMs: Schema.optionalKey(Schema.Int),
      /** A message's length in characters. */
      length: Schema.optionalKey(Schema.Int),
      text: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type AgentFeedbackTrace = typeof AgentFeedbackTrace.Type;

/** Exactly what a requested report sends once the user approves it, already scrubbed. */
export const AgentFeedbackPreview = Schema.Struct({
  kind: AgentFeedbackKind,
  subject: Schema.String,
  expected: Schema.String,
  actual: Schema.String,
  workaround: Schema.String,
  trace: Schema.NullOr(AgentFeedbackTrace),
});
export type AgentFeedbackPreview = typeof AgentFeedbackPreview.Type;

/** The scrubber and the report schema both cap a field at 300 code points. */
const MOD_IDEA_MAX_CODE_POINTS = 300;

const modIdeaPrefix = (appName: string) => `${appName}: `;

/** How much the person may write: the report field holds the app's name before the idea. */
export function modIdeaBudget(appName: string): number {
  return Math.max(0, MOD_IDEA_MAX_CODE_POINTS - [...modIdeaPrefix(appName)].length);
}

/**
 * The whole report for a mod idea the person wrote: no trace, no chat text. The client previews
 * it and the server rebuilds it from the same inputs, so what is shown is what is sent.
 */
export function modIdeaPreview(appName: string, idea: string): AgentFeedbackPreview | null {
  const text = idea.trim();
  if (text === "" || [...text].length > modIdeaBudget(appName)) return null;
  return {
    kind: "missing_capability",
    subject: "general",
    expected: `${modIdeaPrefix(appName)}${text}`,
    actual: "",
    workaround: "",
    trace: null,
  };
}

export const AgentFeedbackRequestStatus = Schema.Literals([
  "pending",
  "sent",
  "declined",
  "cancelled",
]);
export type AgentFeedbackRequestStatus = typeof AgentFeedbackRequestStatus.Type;

export const AgentFeedbackAnswerInput = Schema.Struct({
  threadId: ThreadId,
  turnItemId: TurnItemId,
  answer: Schema.Literals(["send", "decline"]),
  /** Send the card's conversation trace instead of its outline. */
  includeConversation: Schema.optionalKey(Schema.Boolean),
});
export type AgentFeedbackAnswerInput = typeof AgentFeedbackAnswerInput.Type;

const AGENT_FEEDBACK_REQUEST_FAILURE_MESSAGES = {
  load_failed: "Could not load the feedback report.",
  not_found: "This feedback report no longer exists.",
  already_answered: "This feedback report was already answered.",
  feedback_off: "Agent feedback is off, so this report was not sent.",
  record_failed: "Could not record your answer.",
} as const;

export class AgentFeedbackRequestError extends Schema.TaggedError<AgentFeedbackRequestError>()(
  "AgentFeedbackRequestError",
  {
    reason: Schema.Literals(
      Object.keys(AGENT_FEEDBACK_REQUEST_FAILURE_MESSAGES) as Array<
        keyof typeof AGENT_FEEDBACK_REQUEST_FAILURE_MESSAGES
      >,
    ),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return AGENT_FEEDBACK_REQUEST_FAILURE_MESSAGES[this.reason];
  }
}

export const AgentFeedbackModIdeaOfferInput = Schema.Struct({ threadId: ThreadId, runId: RunId });
export type AgentFeedbackModIdeaOfferInput = typeof AgentFeedbackModIdeaOfferInput.Type;

export const AgentFeedbackModIdeaOffer = Schema.Struct({
  appId: Schema.String,
  appName: Schema.String,
});
export type AgentFeedbackModIdeaOffer = typeof AgentFeedbackModIdeaOffer.Type;

/** The preview must still match the server’s own record of the refusal when the person sends. */
export const AgentFeedbackModIdeaSendInput = Schema.Struct({
  ...AgentFeedbackModIdeaOfferInput.fields,
  offer: AgentFeedbackModIdeaOffer,
  requestId: Schema.String.check(Schema.isMaxLength(64)),
  idea: Schema.String.check(Schema.isMaxLength(MOD_IDEA_MAX_CODE_POINTS * 2)),
});
export type AgentFeedbackModIdeaSendInput = typeof AgentFeedbackModIdeaSendInput.Type;

export const AgentFeedbackModIdeaSendResult = Schema.Struct({
  sent: Schema.Boolean,
  duplicate: Schema.Boolean,
});

const MOD_IDEA_REFUSAL_MESSAGES = {
  unavailable: "Mod requests are not available here.",
  unknown_app: "Mod ideas can only be sent for apps listed in Apps & Mods.",
  invalid_idea: "Write one short idea to send.",
  private_details: "The idea holds private details. Remove them and try again.",
  changed_draft: "This idea was changed after it was first sent. Open the form again.",
  failed: "Could not send the idea.",
} as const;

/** A mod idea the server will not send: nothing new was stored or sent. */
export class FeedbackIdeaRefusedError extends Schema.TaggedError<FeedbackIdeaRefusedError>()(
  "FeedbackIdeaRefusedError",
  {
    reason: Schema.Literals(
      Object.keys(MOD_IDEA_REFUSAL_MESSAGES) as Array<keyof typeof MOD_IDEA_REFUSAL_MESSAGES>,
    ),
  },
) {
  override get message() {
    return MOD_IDEA_REFUSAL_MESSAGES[this.reason];
  }
}
