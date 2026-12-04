import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const AppCardStatus = Schema.Literals(["pending", "snoozed", "done", "applied"]);
export type AppCardStatus = typeof AppCardStatus.Type;

export const AppCardKind = Schema.Literals([
  "mail_reply",
  "slack_reply",
  "meeting_prep",
  "task_diff",
  "automation_suggestion",
  "questions",
]);
export type AppCardKind = typeof AppCardKind.Type;

export const AppCardPrimaryAction = Schema.Struct({
  label: TrimmedNonEmptyString,
  kind: Schema.Literals(["send", "post_reply", "apply"]),
});
export type AppCardPrimaryAction = typeof AppCardPrimaryAction.Type;

export const AppCardQuestion = Schema.Struct({
  id: TrimmedNonEmptyString,
  prompt: TrimmedNonEmptyString,
  options: Schema.Array(
    Schema.Struct({
      label: TrimmedNonEmptyString,
      value: TrimmedNonEmptyString,
    }),
  ),
  allowNote: Schema.Boolean,
});
export type AppCardQuestion = typeof AppCardQuestion.Type;

/** Shared card data. App-owned embed URLs point to that app's own /_cards/<kind> route. */
export const AppCardSpec = Schema.Struct({
  id: TrimmedNonEmptyString,
  app: TrimmedNonEmptyString,
  cardKind: AppCardKind,
  title: TrimmedNonEmptyString,
  subtitle: Schema.String,
  status: AppCardStatus,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  draftPayload: Schema.Unknown,
  primaryAction: AppCardPrimaryAction,
  expandPath: TrimmedNonEmptyString,
  embedCardUrl: Schema.optionalKey(TrimmedNonEmptyString),
  questions: Schema.optionalKey(Schema.Array(AppCardQuestion)),
});
export type AppCardSpec = typeof AppCardSpec.Type;
