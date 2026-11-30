import type { AlwaysOnSlackWatchChannel } from "@t3tools/contracts";
import type { AlwaysOnError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  AlwaysOnSlackWatchStore,
  layer as slackWatchStoreLayer,
} from "./AlwaysOnSlackWatchStore.ts";
import { SLACK_WATCH_FIXTURE, type SlackWatchFixtureMessage } from "./slackWatchFixtures.ts";

const MAX_MESSAGES_PER_CHANNEL = 20;

export interface SlackWatchChannelBatch {
  readonly channelId: string;
  readonly label: string | null;
  readonly previousCursor: string | null;
  readonly messages: ReadonlyArray<SlackWatchFixtureMessage>;
  readonly nextCursor: string | null;
}

const compareTs = (left: string, right: string) => {
  const leftNum = Number.parseFloat(left);
  const rightNum = Number.parseFloat(right);
  if (Number.isFinite(leftNum) && Number.isFinite(rightNum)) return leftNum - rightNum;
  return left.localeCompare(right);
};

const fetchFixtureSince = ({
  channelId,
  oldest,
}: {
  readonly channelId: string;
  readonly oldest: string | null;
}): ReadonlyArray<SlackWatchFixtureMessage> => {
  const channel = SLACK_WATCH_FIXTURE.channels[channelId];
  if (channel === undefined) return [];
  const filtered =
    oldest === null
      ? channel.messages
      : channel.messages.filter((message) => compareTs(message.ts, oldest) > 0);
  return filtered.slice(0, MAX_MESSAGES_PER_CHANNEL);
};

const newestTs = (messages: ReadonlyArray<SlackWatchFixtureMessage>) => {
  if (messages.length === 0) return null;
  return messages.reduce(
    (max, message) => (compareTs(message.ts, max) > 0 ? message.ts : max),
    messages[0]!.ts,
  );
};

export class AlwaysOnSlackWatch extends Context.Service<
  AlwaysOnSlackWatch,
  {
    readonly readSubscribed: (input: {
      readonly channels: ReadonlyArray<AlwaysOnSlackWatchChannel>;
    }) => Effect.Effect<ReadonlyArray<SlackWatchChannelBatch>, AlwaysOnError>;
  }
>()("t3/alwaysOn/slackWatch/AlwaysOnSlackWatch") {}

const make = Effect.gen(function* () {
  const store = yield* AlwaysOnSlackWatchStore;

  const readSubscribed: AlwaysOnSlackWatch["Service"]["readSubscribed"] = Effect.fn(
    "AlwaysOnSlackWatch.readSubscribed",
  )(function* (input) {
    if (input.channels.length === 0) return [];
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const batches: SlackWatchChannelBatch[] = [];
    for (const channel of input.channels) {
      const previousCursor = yield* store.getCursor(channel.channelId);
      const messages = fetchFixtureSince({
        channelId: channel.channelId,
        oldest: previousCursor,
      });
      const nextCursor = newestTs(messages) ?? previousCursor;
      if (nextCursor !== null && nextCursor !== previousCursor) {
        yield* store.setCursor({
          channelId: channel.channelId,
          lastTs: nextCursor,
          updatedAtIso: nowIso,
        });
      }
      batches.push({
        channelId: channel.channelId,
        label: channel.label ?? null,
        previousCursor,
        messages,
        nextCursor,
      });
    }
    return batches;
  });

  return AlwaysOnSlackWatch.of({ readSubscribed });
});

export const layer = Layer.effect(AlwaysOnSlackWatch, make).pipe(
  Layer.provide(slackWatchStoreLayer),
);
