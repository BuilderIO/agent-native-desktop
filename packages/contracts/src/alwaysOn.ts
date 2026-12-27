import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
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

export const AlwaysOnBotColor = Schema.Literals(["blue", "green", "amber", "violet", "pink"]);
export type AlwaysOnBotColor = typeof AlwaysOnBotColor.Type;

export const AlwaysOnExternalProvider = Schema.Literals([
  "claude-code",
  "codex",
  "claude",
  "chatgpt",
  "grok-bot",
  "muse",
]);
export type AlwaysOnExternalProvider = typeof AlwaysOnExternalProvider.Type;

export interface AlwaysOnExternalProviderSpec {
  readonly id: AlwaysOnExternalProvider;
  readonly label: string;
  readonly defaultName: string;
  readonly defaultHandle: string;
  readonly color: AlwaysOnBotColor;
  readonly kind: "harness" | "mcp";
  readonly badge: string;
  readonly launchUrl: string | null;
  readonly connectorsUrl: string | null;
}

export const EXTERNAL_ASSISTANT_PROVIDERS: ReadonlyArray<AlwaysOnExternalProviderSpec> = [
  {
    id: "claude-code",
    label: "Claude Code",
    defaultName: "Claude Code",
    defaultHandle: "claude-code",
    color: "amber",
    kind: "harness",
    badge: "CC",
    launchUrl: null,
    connectorsUrl: null,
  },
  {
    id: "codex",
    label: "Codex",
    defaultName: "Codex",
    defaultHandle: "codex",
    color: "blue",
    kind: "harness",
    badge: "CX",
    launchUrl: null,
    connectorsUrl: null,
  },
  {
    id: "claude",
    label: "Claude / Duet",
    defaultName: "Claude",
    defaultHandle: "claude",
    color: "amber",
    kind: "mcp",
    badge: "C",
    launchUrl: "https://claude.ai/new",
    connectorsUrl: "https://claude.ai/settings/connectors",
  },
  {
    id: "chatgpt",
    label: "ChatGPT",
    defaultName: "ChatGPT",
    defaultHandle: "chatgpt",
    color: "green",
    kind: "mcp",
    badge: "G",
    launchUrl: "https://chatgpt.com/",
    connectorsUrl: "https://chatgpt.com/#settings/Connectors",
  },
  {
    id: "grok-bot",
    label: "Grok Bot",
    defaultName: "Grok",
    defaultHandle: "grok",
    color: "violet",
    kind: "mcp",
    badge: "X",
    launchUrl: "https://grok.com/",
    connectorsUrl: "https://grok.com/settings/connectors",
  },
  {
    id: "muse",
    label: "Muse",
    defaultName: "Muse",
    defaultHandle: "muse",
    color: "pink",
    kind: "mcp",
    badge: "M",
    launchUrl: "https://muse.meta.com/",
    connectorsUrl: "https://muse.meta.com/settings/connectors",
  },
];

export function getExternalAssistantProvider(
  provider: AlwaysOnExternalProvider | undefined,
): AlwaysOnExternalProviderSpec | undefined {
  return provider === undefined
    ? undefined
    : EXTERNAL_ASSISTANT_PROVIDERS.find((entry) => entry.id === provider);
}

export function isConsumerExternalProvider(
  provider: AlwaysOnExternalProvider | undefined,
): boolean {
  return getExternalAssistantProvider(provider)?.kind === "mcp";
}

export const AlwaysOnBotAvatarSeed = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

export const AlwaysOnBotHandle = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,47}$/));

export function deriveAlwaysOnBotHandle(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/\p{Mark}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 40)
      .replace(/^-+|-+$/g, "") || "assistant"
  );
}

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
  /** Runs only when started, by the app, never at `timeOfDay`. */
  manual: Schema.optionalKey(Schema.Boolean),
  /** Set by the server once the wake exists as a scheduled task. */
  scheduledTaskId: Schema.optionalKey(Schema.NullOr(ScheduledTaskId)),
});
export type AlwaysOnWake = typeof AlwaysOnWake.Type;

export const AlwaysOnBot = Schema.Struct({
  id: AlwaysOnBotId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(ALWAYS_ON_BOT_NAME_MAX)),
  icon: AlwaysOnBotIcon,
  isDefault: Schema.Boolean,
  handle: Schema.optionalKey(AlwaysOnBotHandle),
  color: Schema.optionalKey(AlwaysOnBotColor),
  avatarSeed: Schema.optionalKey(AlwaysOnBotAvatarSeed),
  externalProvider: Schema.optionalKey(AlwaysOnExternalProvider),
  allowTeammateMentions: Schema.optionalKey(Schema.Boolean),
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
  "task_rollup",
  "app_view",
  "slack_watch",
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
  reason: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  details: Schema.optionalKey(
    Schema.Array(ProactiveCardDetail).check(Schema.isMaxLength(ALWAYS_ON_CARD_DETAILS_MAX)),
  ),
  app: Schema.optionalKey(ProactiveCardApp),
  /** Clients clamp it, so a card that asks for too much still arrives. */
  height: Schema.optionalKey(
    Schema.Finite.annotate({
      description:
        "Starting height of the inline app preview in px, 160 to 560 (default 300). The app resizes it to fit when it can.",
    }),
  ),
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

const AlwaysOnCardPattern = Schema.Struct({
  key: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
});
export type AlwaysOnCardPattern = typeof AlwaysOnCardPattern.Type;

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
  pattern: Schema.optionalKey(AlwaysOnCardPattern),
  acceptedActionIndex: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  canGraduateToAutonomous: Schema.optionalKey(Schema.Boolean),
  autoHandled: Schema.optionalKey(Schema.Boolean),
});
export type AlwaysOnFeedItem = typeof AlwaysOnFeedItem.Type;

export const AlwaysOnState = Schema.Struct({
  bots: Schema.Array(AlwaysOnBot),
  feed: Schema.Array(AlwaysOnFeedItem),
  autoHandlePatterns: Schema.optionalKey(Schema.Array(AlwaysOnCardPattern)),
  unreadCount: Schema.Int,
  /** The server's IANA zone, which quiet hours and wake times follow. */
  timeZone: TrimmedNonEmptyString,
});
export type AlwaysOnState = typeof AlwaysOnState.Type;

export const AlwaysOnSubscribeInput = Schema.Struct({});
export type AlwaysOnSubscribeInput = typeof AlwaysOnSubscribeInput.Type;

const AlwaysOnBotProfileInput = Schema.Struct({
  color: Schema.optionalKey(AlwaysOnBotColor),
  avatarSeed: Schema.optionalKey(AlwaysOnBotAvatarSeed),
  externalProvider: Schema.optionalKey(AlwaysOnExternalProvider),
  allowTeammateMentions: Schema.optionalKey(Schema.Boolean),
  handle: Schema.optionalKey(AlwaysOnBotHandle),
  /** Omitted: create a new bot. */
  id: Schema.optionalKey(AlwaysOnBotId),
  name: Schema.String.check(Schema.isMaxLength(ALWAYS_ON_BOT_NAME_MAX)),
  icon: AlwaysOnBotIcon,
  instructions: Schema.String.check(Schema.isMaxLength(ALWAYS_ON_BOT_INSTRUCTIONS_MAX)),
  proactive: Schema.Boolean,
  wakes: Schema.Array(AlwaysOnWake),
});
export const AlwaysOnUpsertBotInput = Schema.Union([
  AlwaysOnBotProfileInput,
  Schema.Struct({
    id: AlwaysOnBotId,
    allowTeammateMentions: Schema.Boolean,
    name: Schema.optionalKey(Schema.Never),
  }),
]);
export type AlwaysOnUpsertBotInput = typeof AlwaysOnUpsertBotInput.Type;

export const AlwaysOnMentionSource = Schema.Struct({
  conversationId: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._:-]{1,200}$/)),
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
});

export const AlwaysOnDiscussionMention = Schema.Struct({
  handle: AlwaysOnBotHandle,
  source: AlwaysOnMentionSource,
  deliveryId: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._:-]{1,160}$/)),
});
export const decodeAlwaysOnDiscussionMention = Schema.decodeUnknownSync(AlwaysOnDiscussionMention);

export const AlwaysOnBotMentionInput = Schema.Struct({
  app: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,47}$/)),
  handle: AlwaysOnBotHandle,
  deliveryId: AlwaysOnDiscussionMention.fields.deliveryId,
  editorProvider: Schema.optionalKey(ProviderInstanceId),
  sender: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  /** Set only by a trusted connector after verifying the workspace sender is the owner. */
  senderIsOwner: Schema.optionalKey(Schema.Boolean),
  source: Schema.optionalKey(AlwaysOnMentionSource),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
});
export type AlwaysOnBotMentionInput = typeof AlwaysOnBotMentionInput.Type;

/** One typed message answered by a connected Claude with nothing else in reach; see `ProviderInstance.privateReply`. */
export const AlwaysOnPrivateReplyInput = Schema.Struct({
  editorProvider: ProviderInstanceId,
  /** A person's message is capped at 8,000 characters; the mod purposes carry code. */
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(200_000)),
  purpose: Schema.optionalKey(Schema.Literals(["mod-check", "mod-fit"])),
});
export type AlwaysOnPrivateReplyInput = typeof AlwaysOnPrivateReplyInput.Type;

export const AlwaysOnBotResult = Schema.Struct({ bot: AlwaysOnBot });
export type AlwaysOnBotResult = typeof AlwaysOnBotResult.Type;

export const AlwaysOnEnsureBotInput = Schema.Struct({ id: AlwaysOnBotId });
export type AlwaysOnEnsureBotInput = typeof AlwaysOnEnsureBotInput.Type;

export const AlwaysOnDeleteBotInput = Schema.Struct({ id: AlwaysOnBotId });
export type AlwaysOnDeleteBotInput = typeof AlwaysOnDeleteBotInput.Type;

export const AlwaysOnDeleteBotResult = Schema.Struct({ id: AlwaysOnBotId });
export type AlwaysOnDeleteBotResult = typeof AlwaysOnDeleteBotResult.Type;

export const AlwaysOnFeedActionInput = Schema.Struct({
  /** For read and dismiss, omitting this targets every item in scope. */
  itemId: Schema.optionalKey(AlwaysOnFeedItemId),
  botId: Schema.optionalKey(AlwaysOnBotId),
  action: Schema.Literals(["read", "dismiss", "accept", "graduate", "decline", "revoke"]),
  actionIndex: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  patternKey: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(768))),
});
export type AlwaysOnFeedActionInput = typeof AlwaysOnFeedActionInput.Type;

export const AlwaysOnFeedActionResult = Schema.Struct({ changed: Schema.Int });
export type AlwaysOnFeedActionResult = typeof AlwaysOnFeedActionResult.Type;

export const AlwaysOnWakeNowInput = Schema.Struct({
  botId: AlwaysOnBotId,
  wakeId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type AlwaysOnWakeNowInput = typeof AlwaysOnWakeNowInput.Type;

export const AlwaysOnWakeNowResult = Schema.Struct({ threadId: ThreadId });
export type AlwaysOnWakeNowResult = typeof AlwaysOnWakeNowResult.Type;

/** A storage error is distinct from an empty memory document. */
export const AlwaysOnMemoryUnavailableReason = Schema.Literals(["unreadable"]);
export type AlwaysOnMemoryUnavailableReason = typeof AlwaysOnMemoryUnavailableReason.Type;

const unavailable = Schema.Struct({
  state: Schema.Literal("unavailable"),
  reason: AlwaysOnMemoryUnavailableReason,
  detail: Schema.optionalKey(Schema.String),
});

/** `memory` is MEMORY.md, what the Assistant learned. `user` is USER.md, what it knows about the person. */
export const AlwaysOnMemoryTarget = Schema.Literals(["memory", "user"]);
export type AlwaysOnMemoryTarget = typeof AlwaysOnMemoryTarget.Type;

export const AlwaysOnMemoryDocument = Schema.Struct({
  target: AlwaysOnMemoryTarget,
  text: Schema.String,
  /** Opaque. Send it back on edit; a stale one is refused with code `conflict`. */
  revision: Schema.String,
  /** Maximum supported document length. */
  charLimit: Schema.Int,
});
export type AlwaysOnMemoryDocument = typeof AlwaysOnMemoryDocument.Type;

export const AlwaysOnMemoryReadInput = Schema.Struct({});
export type AlwaysOnMemoryReadInput = typeof AlwaysOnMemoryReadInput.Type;

export const AlwaysOnMemoryReadResult = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("available"),
    documents: Schema.Array(AlwaysOnMemoryDocument),
  }),
  unavailable,
]);
export type AlwaysOnMemoryReadResult = typeof AlwaysOnMemoryReadResult.Type;

export const AlwaysOnMemoryEditInput = Schema.Struct({
  target: AlwaysOnMemoryTarget,
  text: Schema.String,
  revision: Schema.String,
});
export type AlwaysOnMemoryEditInput = typeof AlwaysOnMemoryEditInput.Type;

export const AlwaysOnSkillId = TrimmedNonEmptyString.pipe(Schema.brand("AlwaysOnSkillId"));
export type AlwaysOnSkillId = typeof AlwaysOnSkillId.Type;

/** `bundled` ships with the app: readable, never editable or deletable. */
export const AlwaysOnSkillSource = Schema.Literals(["bundled", "learned", "imported"]);
export type AlwaysOnSkillSource = typeof AlwaysOnSkillSource.Type;

export const AlwaysOnSkillSummary = Schema.Struct({
  id: AlwaysOnSkillId,
  name: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  source: AlwaysOnSkillSource,
});
export type AlwaysOnSkillSummary = typeof AlwaysOnSkillSummary.Type;

export const AlwaysOnSkillListInput = Schema.Struct({});
export type AlwaysOnSkillListInput = typeof AlwaysOnSkillListInput.Type;

export const AlwaysOnSkillListResult = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("available"),
    skills: Schema.Array(AlwaysOnSkillSummary),
  }),
  unavailable,
]);
export type AlwaysOnSkillListResult = typeof AlwaysOnSkillListResult.Type;

export const AlwaysOnSkillReadInput = Schema.Struct({ id: AlwaysOnSkillId });
export type AlwaysOnSkillReadInput = typeof AlwaysOnSkillReadInput.Type;

export const AlwaysOnSkillDocument = Schema.Struct({
  id: AlwaysOnSkillId,
  text: Schema.String,
  revision: Schema.String,
});
export type AlwaysOnSkillDocument = typeof AlwaysOnSkillDocument.Type;

export const AlwaysOnSkillEditInput = Schema.Struct({
  id: AlwaysOnSkillId,
  text: Schema.String,
  revision: Schema.String,
});
export type AlwaysOnSkillEditInput = typeof AlwaysOnSkillEditInput.Type;

export const AlwaysOnSkillDeleteInput = Schema.Struct({ id: AlwaysOnSkillId });
export type AlwaysOnSkillDeleteInput = typeof AlwaysOnSkillDeleteInput.Type;

export const AlwaysOnSkillDeleteResult = Schema.Struct({ id: AlwaysOnSkillId });
export type AlwaysOnSkillDeleteResult = typeof AlwaysOnSkillDeleteResult.Type;

/** Whether the Google account behind Gmail or Calendar is linked; `unknown` when the app could not say. */
export const AlwaysOnServiceConnection = Schema.Literals([
  "connected",
  "not_connected",
  "syncing",
  "reconnect",
  "unknown",
]);
export type AlwaysOnServiceConnection = typeof AlwaysOnServiceConnection.Type;

export const AlwaysOnConnectionsInput = Schema.Struct({
  includeOnboardingApps: Schema.optionalKey(Schema.Boolean),
});
export type AlwaysOnConnectionsInput = typeof AlwaysOnConnectionsInput.Type;

export const AlwaysOnConnectionsResult = Schema.Struct({
  mail: AlwaysOnServiceConnection,
  calendar: AlwaysOnServiceConnection,
  content: Schema.optionalKey(AlwaysOnServiceConnection),
  slack: Schema.optionalKey(AlwaysOnServiceConnection),
  github: Schema.optionalKey(AlwaysOnServiceConnection),
});
export type AlwaysOnConnectionsResult = typeof AlwaysOnConnectionsResult.Type;

/**
 * Why a memory or skill call did not apply, for clients that act on it. `conflict`: the revision is
 * stale and nothing was written. `refused`: the target cannot be changed, such as a bundled skill.
 * `notFound`: no such skill. `unavailable`: the app-owned files could not be read.
 */
export const AlwaysOnErrorCode = Schema.Literals([
  "conflict",
  "refused",
  "notFound",
  "unavailable",
]);
export type AlwaysOnErrorCode = typeof AlwaysOnErrorCode.Type;

export class AlwaysOnError extends Schema.TaggedError<AlwaysOnError>()("AlwaysOnError", {
  message: Schema.String,
  code: Schema.optional(AlwaysOnErrorCode),
  botId: Schema.optional(AlwaysOnBotId),
  cause: Schema.optional(Schema.Defect()),
}) {}

export const ALWAYS_ON_DEFAULT_QUIET_START = "21:00";
export const ALWAYS_ON_DEFAULT_QUIET_END = "08:00";

/** How often the agent may reach the person. `none` pauses every card; chatting still works. */
export const AlwaysOnFrequency = Schema.Literals(["more", "balanced", "fewer", "none"]);
export type AlwaysOnFrequency = typeof AlwaysOnFrequency.Type;
export const ALWAYS_ON_DEFAULT_FREQUENCY: AlwaysOnFrequency = "balanced";

/** Trust-ladder rung 1: channels the always-on Agent may read (never post). */
export const AlwaysOnSlackWatchChannel = Schema.Struct({
  channelId: TrimmedNonEmptyString.check(Schema.isPattern(/^C[A-Z0-9]+$/)),
  label: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(ALWAYS_ON_BOT_NAME_MAX)),
  ),
});
export type AlwaysOnSlackWatchChannel = typeof AlwaysOnSlackWatchChannel.Type;

export const AlwaysOnSlackWatchSettings = Schema.Struct({
  channels: Schema.Array(AlwaysOnSlackWatchChannel).check(Schema.isMaxLength(24)),
});
export type AlwaysOnSlackWatchSettings = typeof AlwaysOnSlackWatchSettings.Type;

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
  frequency: AlwaysOnFrequency.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(ALWAYS_ON_DEFAULT_FREQUENCY)),
  ),
  /** Hold the machine awake while on power so wake times fire overnight. */
  stayAwake: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  /** Let a time-sensitive card alert through quiet hours. Frequency limits still apply. */
  breakThrough: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  slackWatch: AlwaysOnSlackWatchSettings.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({ channels: [] })),
  ),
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
  frequency: Schema.optionalKey(AlwaysOnFrequency),
  stayAwake: Schema.optionalKey(Schema.Boolean),
  breakThrough: Schema.optionalKey(Schema.Boolean),
  slackWatch: Schema.optionalKey(
    Schema.Struct({
      channels: Schema.optionalKey(Schema.Array(AlwaysOnSlackWatchChannel)),
    }),
  ),
});
export type AlwaysOnSettingsPatch = typeof AlwaysOnSettingsPatch.Type;
