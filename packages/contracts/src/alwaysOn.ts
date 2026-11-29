import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const AlwaysOnBotId = TrimmedNonEmptyString.pipe(Schema.brand("AlwaysOnBotId"));
export type AlwaysOnBotId = typeof AlwaysOnBotId.Type;

export const AlwaysOnFeedItemId = TrimmedNonEmptyString.pipe(Schema.brand("AlwaysOnFeedItemId"));
export type AlwaysOnFeedItemId = typeof AlwaysOnFeedItemId.Type;

export const ALWAYS_ON_DEFAULT_BOT_ID = "assistant" as AlwaysOnBotId;

export const ALWAYS_ON_BOT_NAME_MAX = 48;
export const ALWAYS_ON_BOT_INSTRUCTIONS_MAX = 4_000;
const ALWAYS_ON_CARD_TITLE_MAX = 120;
const ALWAYS_ON_CARD_SUMMARY_MAX = 600;
const ALWAYS_ON_CARD_DETAILS_MAX = 6;
const ALWAYS_ON_CARD_ACTIONS_MAX = 3;

/** Glyph keys the clients map to their own icon sets; a closed list keeps both apps in step. */
export const AlwaysOnBotIcon = Schema.Literals([
  "bot",
  "inbox",
  "calendar",
  "bolt",
  "book",
  "heart",
  "compass",
  "terminal",
]);
export type AlwaysOnBotIcon = typeof AlwaysOnBotIcon.Type;

export const AlwaysOnWakeKind = Schema.Literals(["brief", "check_in", "custom"]);
export type AlwaysOnWakeKind = typeof AlwaysOnWakeKind.Type;

const TimeOfDay = TrimmedNonEmptyString.check(
  Schema.isPattern(/^([01]?\d|2[0-3]):([0-5]\d)$/),
).annotate({
  description: "Local time as HH:MM, such as 08:00.",
});

/** One scheduled moment the bot wakes on its own. Fixed times keep nights quiet without a clock check. */
export const AlwaysOnWake = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: AlwaysOnWakeKind,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(ALWAYS_ON_BOT_NAME_MAX)),
  timeOfDay: TimeOfDay,
  /** 0 is Sunday. Omitted: every day. */
  weekdays: Schema.optionalKey(
    Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }))),
  ),
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(ALWAYS_ON_BOT_INSTRUCTIONS_MAX)),
  enabled: Schema.Boolean,
  /** Set by the server once the wake exists as a scheduled task. */
  scheduledTaskId: Schema.optionalKey(Schema.NullOr(ScheduledTaskId)),
});
export type AlwaysOnWake = typeof AlwaysOnWake.Type;

export const AlwaysOnBot = Schema.Struct({
  id: AlwaysOnBotId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(ALWAYS_ON_BOT_NAME_MAX)),
  icon: AlwaysOnBotIcon,
  isDefault: Schema.Boolean,
  /** Standing instructions: who the bot is for and what it watches. Sent with every wake. */
  instructions: Schema.String.check(Schema.isMaxLength(ALWAYS_ON_BOT_INSTRUCTIONS_MAX)),
  /** False pauses this bot's wakes and proactive cards; chatting with it still works. */
  proactive: Schema.Boolean,
  wakes: Schema.Array(AlwaysOnWake),
  /** Null until the first open creates the long-running thread. */
  threadId: Schema.NullOr(ThreadId),
  projectId: Schema.NullOr(ProjectId),
  modelSelection: Schema.NullOr(ModelSelection),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AlwaysOnBot = typeof AlwaysOnBot.Type;

export const ProactiveCardKind = Schema.Literals([
  "note",
  "calendar_glance",
  "mail_digest",
  "app_view",
]);
export type ProactiveCardKind = typeof ProactiveCardKind.Type;

export const ProactiveUrgency = Schema.Literals(["normal", "time_sensitive"]);
export type ProactiveUrgency = typeof ProactiveUrgency.Type;

/** An Agent-Native app and a path inside it. The client resolves the app's origin from its own catalog. */
export const ProactiveCardApp = Schema.Struct({
  appId: TrimmedNonEmptyString.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/)),
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
});
export type ProactiveCardApp = typeof ProactiveCardApp.Type;

/** A tappable follow-up. It only sends `prompt` into the bot's thread; the card itself runs nothing. */
export const ProactiveCardAction = Schema.Struct({
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(40)),
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(400)),
});
export type ProactiveCardAction = typeof ProactiveCardAction.Type;

export const ProactiveCardDetail = Schema.Struct({
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(40)),
  value: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
});
export type ProactiveCardDetail = typeof ProactiveCardDetail.Type;

export const ProactiveCard = Schema.Struct({
  kind: ProactiveCardKind,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(ALWAYS_ON_CARD_TITLE_MAX)),
  summary: Schema.String.check(Schema.isMaxLength(ALWAYS_ON_CARD_SUMMARY_MAX)),
  details: Schema.optionalKey(
    Schema.Array(ProactiveCardDetail).check(Schema.isMaxLength(ALWAYS_ON_CARD_DETAILS_MAX)),
  ),
  app: Schema.optionalKey(ProactiveCardApp),
  actions: Schema.optionalKey(
    Schema.Array(ProactiveCardAction).check(Schema.isMaxLength(ALWAYS_ON_CARD_ACTIONS_MAX)),
  ),
  urgency: ProactiveUrgency,
  /** Cards sharing a key inside the dedupe window are dropped, so a repeating check stays quiet. */
  dedupeKey: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
});
export type ProactiveCard = typeof ProactiveCard.Type;

export const AlwaysOnFeedStatus = Schema.Literals(["delivered", "held", "dismissed"]);
export type AlwaysOnFeedStatus = typeof AlwaysOnFeedStatus.Type;

export const AlwaysOnFeedItem = Schema.Struct({
  id: AlwaysOnFeedItemId,
  botId: AlwaysOnBotId,
  threadId: ThreadId,
  card: ProactiveCard,
  status: AlwaysOnFeedStatus,
  createdAt: IsoDateTime,
  /** While held in quiet hours: when the card is released. */
  releaseAt: Schema.NullOr(IsoDateTime),
  readAt: Schema.NullOr(IsoDateTime),
});
export type AlwaysOnFeedItem = typeof AlwaysOnFeedItem.Type;

export const AlwaysOnHermesStatus = Schema.Struct({
  installed: Schema.Boolean,
  version: Schema.NullOr(Schema.String),
  /** The provider instance the always-on bots use when Hermes is ready. */
  providerInstanceId: Schema.NullOr(TrimmedNonEmptyString),
  /** True while an install started from the app is running. */
  installing: Schema.Boolean,
  /** The last install failure, if any, in one line. */
  installError: Schema.NullOr(Schema.String),
});
export type AlwaysOnHermesStatus = typeof AlwaysOnHermesStatus.Type;

export const AlwaysOnState = Schema.Struct({
  bots: Schema.Array(AlwaysOnBot),
  feed: Schema.Array(AlwaysOnFeedItem),
  unreadCount: Schema.Int,
  hermes: AlwaysOnHermesStatus,
  /** The server's IANA zone, which quiet hours and wake times follow. */
  timeZone: TrimmedNonEmptyString,
});
export type AlwaysOnState = typeof AlwaysOnState.Type;

export const AlwaysOnSubscribeInput = Schema.Struct({});
export type AlwaysOnSubscribeInput = typeof AlwaysOnSubscribeInput.Type;

export const AlwaysOnUpsertBotInput = Schema.Struct({
  /** Omitted: create a new bot. */
  id: Schema.optionalKey(AlwaysOnBotId),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(ALWAYS_ON_BOT_NAME_MAX)),
  icon: AlwaysOnBotIcon,
  instructions: Schema.String.check(Schema.isMaxLength(ALWAYS_ON_BOT_INSTRUCTIONS_MAX)),
  proactive: Schema.Boolean,
  wakes: Schema.Array(AlwaysOnWake),
});
export type AlwaysOnUpsertBotInput = typeof AlwaysOnUpsertBotInput.Type;

export const AlwaysOnBotResult = Schema.Struct({ bot: AlwaysOnBot });
export type AlwaysOnBotResult = typeof AlwaysOnBotResult.Type;

export const AlwaysOnEnsureBotInput = Schema.Struct({ id: AlwaysOnBotId });
export type AlwaysOnEnsureBotInput = typeof AlwaysOnEnsureBotInput.Type;

export const AlwaysOnDeleteBotInput = Schema.Struct({ id: AlwaysOnBotId });
export type AlwaysOnDeleteBotInput = typeof AlwaysOnDeleteBotInput.Type;

export const AlwaysOnDeleteBotResult = Schema.Struct({ id: AlwaysOnBotId });
export type AlwaysOnDeleteBotResult = typeof AlwaysOnDeleteBotResult.Type;

export const AlwaysOnFeedActionInput = Schema.Struct({
  /** Omitted: every item in scope. */
  itemId: Schema.optionalKey(AlwaysOnFeedItemId),
  botId: Schema.optionalKey(AlwaysOnBotId),
  action: Schema.Literals(["read", "dismiss"]),
});
export type AlwaysOnFeedActionInput = typeof AlwaysOnFeedActionInput.Type;

export const AlwaysOnFeedActionResult = Schema.Struct({ changed: Schema.Int });
export type AlwaysOnFeedActionResult = typeof AlwaysOnFeedActionResult.Type;

export const AlwaysOnSetupHermesInput = Schema.Struct({});
export type AlwaysOnSetupHermesInput = typeof AlwaysOnSetupHermesInput.Type;

export const AlwaysOnWakeNowInput = Schema.Struct({
  botId: AlwaysOnBotId,
  wakeId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type AlwaysOnWakeNowInput = typeof AlwaysOnWakeNowInput.Type;

export const AlwaysOnWakeNowResult = Schema.Struct({ threadId: ThreadId });
export type AlwaysOnWakeNowResult = typeof AlwaysOnWakeNowResult.Type;

export class AlwaysOnError extends Schema.TaggedError<AlwaysOnError>()("AlwaysOnError", {
  message: Schema.String,
  botId: Schema.optional(AlwaysOnBotId),
  cause: Schema.optional(Schema.Defect()),
}) {}

export const ALWAYS_ON_DEFAULT_QUIET_START = "22:00";
export const ALWAYS_ON_DEFAULT_QUIET_END = "07:30";
export const ALWAYS_ON_DEFAULT_LIMIT_PER_HOUR = 2;
export const ALWAYS_ON_DEFAULT_LIMIT_PER_DAY = 8;

/** Server-wide pacing for proactive cards. Times are local to the server. */
export const AlwaysOnSettings = Schema.Struct({
  quietHours: Schema.Struct({
    enabled: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    start: TimeOfDay.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(ALWAYS_ON_DEFAULT_QUIET_START)),
    ),
    end: TimeOfDay.pipe(Schema.withDecodingDefaultKey(Effect.succeed(ALWAYS_ON_DEFAULT_QUIET_END))),
  }).pipe(
    Schema.withDecodingDefaultKey(
      Effect.succeed({
        enabled: true,
        start: ALWAYS_ON_DEFAULT_QUIET_START,
        end: ALWAYS_ON_DEFAULT_QUIET_END,
      }),
    ),
  ),
  limits: Schema.Struct({
    perHour: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(ALWAYS_ON_DEFAULT_LIMIT_PER_HOUR)),
    ),
    perDay: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(ALWAYS_ON_DEFAULT_LIMIT_PER_DAY)),
    ),
  }).pipe(
    Schema.withDecodingDefaultKey(
      Effect.succeed({
        perHour: ALWAYS_ON_DEFAULT_LIMIT_PER_HOUR,
        perDay: ALWAYS_ON_DEFAULT_LIMIT_PER_DAY,
      }),
    ),
  ),
  /** Let a time-sensitive card alert through quiet hours. Rate limits still apply. */
  breakThrough: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
});
export type AlwaysOnSettings = typeof AlwaysOnSettings.Type;

export const AlwaysOnSettingsPatch = Schema.Struct({
  quietHours: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.optionalKey(Schema.Boolean),
      start: Schema.optionalKey(TimeOfDay),
      end: Schema.optionalKey(TimeOfDay),
    }),
  ),
  limits: Schema.optionalKey(
    Schema.Struct({
      perHour: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 }))),
      perDay: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
    }),
  ),
  breakThrough: Schema.optionalKey(Schema.Boolean),
});
export type AlwaysOnSettingsPatch = typeof AlwaysOnSettingsPatch.Type;
