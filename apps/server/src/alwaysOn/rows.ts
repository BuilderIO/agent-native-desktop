import {
  AlwaysOnBot,
  AlwaysOnExternalProvider,
  AlwaysOnFeedItem,
  AlwaysOnWake,
  isConsumerExternalProvider,
  ProactiveCard,
} from "@t3tools/contracts/alwaysOn";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export interface BotRow {
  readonly id: string;
  readonly handle: string | null;
  readonly color: string;
  readonly avatar_seed: string | null;
  readonly external_provider: string | null;
  readonly allow_teammate_mentions: number;
  readonly name: string;
  readonly icon: string;
  readonly is_default: number;
  readonly instructions: string;
  readonly proactive: number;
  readonly wakes: string;
  readonly thread_id: string | null;
  readonly project_id: string | null;
  readonly model_selection: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface FeedRow {
  readonly id: string;
  readonly bot_id: string;
  readonly thread_id: string;
  readonly card: string;
  readonly status: string;
  readonly created_at: string;
  readonly created_at_ms: number;
  readonly release_at: string | null;
  readonly release_at_ms: number | null;
  readonly read_at: string | null;
  readonly accepted_action_index: number | null;
  readonly auto_handled: number;
}

const WakesJson = Schema.fromJsonString(Schema.Array(AlwaysOnWake));
const ModelJson = Schema.fromJsonString(ModelSelection);
const CardJson = Schema.fromJsonString(ProactiveCard);

const decodeBot = Schema.decodeUnknownEffect(AlwaysOnBot);
const decodeExternalProvider = Schema.decodeUnknownEffect(AlwaysOnExternalProvider);
const decodeFeedItem = Schema.decodeUnknownEffect(AlwaysOnFeedItem);
const decodeWakes = Schema.decodeUnknownEffect(WakesJson);
const decodeModel = Schema.decodeUnknownEffect(ModelJson);
const decodeCard = Schema.decodeUnknownEffect(CardJson);

export const decodeBotRow = Effect.fn("alwaysOn.decodeBotRow")(function* (row: BotRow) {
  const wakes = yield* decodeWakes(row.wakes);
  const modelSelection =
    row.model_selection === null ? null : yield* decodeModel(row.model_selection);
  const externalProvider =
    row.external_provider === null
      ? undefined
      : yield* decodeExternalProvider(row.external_provider);
  return yield* decodeBot({
    id: row.id,
    ...(row.handle === null ? {} : { handle: row.handle }),
    color: row.color,
    ...(row.avatar_seed === null ? {} : { avatarSeed: row.avatar_seed }),
    ...(externalProvider === undefined ? {} : { externalProvider }),
    // Preview databases seeded unregistered assistants with sharing enabled; consumer external bots stay private.
    allowTeammateMentions:
      row.handle !== null &&
      row.allow_teammate_mentions === 1 &&
      !isConsumerExternalProvider(externalProvider),
    name: row.name,
    icon: row.icon,
    isDefault: row.is_default === 1,
    instructions: row.instructions,
    proactive: row.proactive === 1,
    wakes,
    threadId: row.thread_id,
    projectId: row.project_id,
    modelSelection,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
});

export const decodeFeedRow = Effect.fn("alwaysOn.decodeFeedRow")(function* (row: FeedRow) {
  const card = yield* decodeCard(row.card);
  return yield* decodeFeedItem({
    id: row.id,
    botId: row.bot_id,
    threadId: row.thread_id,
    card,
    status: row.status,
    createdAt: row.created_at,
    releaseAt: row.release_at,
    readAt: row.read_at,
    ...(row.accepted_action_index == null
      ? {}
      : { acceptedActionIndex: row.accepted_action_index }),
    ...(row.auto_handled === 1 ? { autoHandled: true } : {}),
  });
});
